// Rostro y barba: recortar la cara de la foto y detectar vello facial
import sharp from 'sharp';

const img = (data, mimeType = 'image/png') => ({ inlineData: { mimeType, data } });

async function askYesNo(genAI, parts) {
  try {
    const model = genAI.getGenerativeModel({ model: 'gemini-2.5-flash', generationConfig: { temperature: 0 } });
    const r = await model.generateContent(parts);
    const t = (await r.response).text().trim().toUpperCase();
    if (/^S[IÍ]\b/.test(t)) return true;
    if (/^NO\b/.test(t)) return false;
    return null;
  } catch (e) {
    console.error('No se pudo revisar la barba:', e.message);
    return null; // sin dato: no se corrige nada
  }
}

// ¿La persona de la foto original tiene barba o bigote?
export function photoHasBeard(genAI, photoBase64, mimeType) {
  return askYesNo(genAI, [
    { text: 'Mira SOLO a la persona principal (la más grande en la foto). ¿Tiene barba, bigote, chivo o barba de pocos días claramente visible? Una sombra por mala iluminación NO cuenta. Responde únicamente SI o NO.' },
    img(photoBase64, mimeType)
  ]);
}

// ¿El personaje que representa a la persona (no el agente) salió con barba?
export function portraitHasBeard(genAI, portraitBase64, agentBase64) {
  return askYesNo(genAI, [
    { text: 'IMAGEN A: retrato con dos personajes. IMAGEN B: el "agente". En la IMAGEN A, ignora al personaje que es el agente de la IMAGEN B y mira SOLO al otro personaje. ¿Ese otro personaje tiene barba, bigote, chivo o sombra de barba, aunque sea ligera? Responde únicamente SI o NO.' },
    { text: 'IMAGEN A:' }, img(portraitBase64),
    { text: 'IMAGEN B:' }, img(agentBase64, 'image/jpeg')
  ]);
}

// Recorta el rostro de la foto para que el modelo lo vea en grande (mejora el parecido)
export async function cropFace(genAI, photoBuffer) {
  try {
    const upright = await sharp(photoBuffer).rotate().jpeg({ quality: 95 }).toBuffer();
    const { width, height } = await sharp(upright).metadata();
    const model = genAI.getGenerativeModel({
      model: 'gemini-2.5-flash',
      generationConfig: { temperature: 0, responseMimeType: 'application/json' }
    });
    const r = await model.generateContent([
      { text: 'Detecta la cara de la persona principal (la más grande). Responde solo JSON: {"box_2d":[ymin,xmin,ymax,xmax]} normalizado de 0 a 1000.' },
      img(upright.toString('base64'), 'image/jpeg')
    ]);
    const data = JSON.parse((await r.response).text());
    const [y0, x0, y1, x1] = (Array.isArray(data) ? data[0] : data).box_2d;
    // margen para incluir cabello, orejas y mentón
    const mx = (x1 - x0) * 0.35, my = (y1 - y0) * 0.35;
    const left = Math.max(0, Math.round(((x0 - mx) / 1000) * width));
    const top = Math.max(0, Math.round(((y0 - my) / 1000) * height));
    const w = Math.min(width, Math.round(((x1 + mx) / 1000) * width)) - left;
    const h = Math.min(height, Math.round(((y1 + my) / 1000) * height)) - top;
    if (!(w > 40 && h > 40)) return null;
    const out = await sharp(upright).extract({ left, top, width: w, height: h })
      .resize(768, 768, { fit: 'inside' }).jpeg({ quality: 95 }).toBuffer();
    return out.toString('base64');
  } catch (e) {
    console.error('No se pudo recortar el rostro:', e.message);
    return null;
  }
}
