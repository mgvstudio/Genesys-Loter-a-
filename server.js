import express from 'express';
import multer from 'multer';
import cors from 'cors';
import dotenv from 'dotenv';
import { GoogleGenerativeAI } from '@google/generative-ai';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import sharp from 'sharp';
import QRCode from 'qrcode';
import os from 'os';
import { sendZip } from './zip.js';
import { photoHasBeard, portraitHasBeard, cropFace } from './beard.js';
import crypto from 'crypto';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

// Configuración de multer para manejar uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const uploadDir = path.join(__dirname, 'uploads');
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir);
    }
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    cb(null, Date.now() + '-' + file.originalname);
  }
});

const upload = multer({
  storage: storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB max
  fileFilter: (req, file, cb) => {
    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (allowedTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Tipo de archivo no permitido. Solo JPG, PNG y WEBP'));
    }
  }
});

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static('public'));
app.use('/downloads', express.static('downloads'));

// Inicializar Gemini AI
const genAI = new GoogleGenerativeAI(process.env.GOOGLE_API_KEY);

// Función para limpiar archivos antiguos (mantener solo 30)
async function cleanOldFiles() {
  try {
    const downloadDir = path.join(__dirname, 'downloads');
    if (!fs.existsSync(downloadDir)) return;
    
    const files = fs.readdirSync(downloadDir)
      .filter(file => file.startsWith('figura_') && file.endsWith('.png'))
      .map(file => ({
        name: file,
        path: path.join(downloadDir, file),
        time: fs.statSync(path.join(downloadDir, file)).mtime
      }))
      .sort((a, b) => b.time - a.time);
    
    if (files.length > 300) {
      const filesToDelete = files.slice(300);
      filesToDelete.forEach(file => {
        fs.unlinkSync(file.path);
        console.log('Archivo eliminado:', file.name);
      });
    }
  } catch (error) {
    console.error('Error limpiando archivos:', error);
  }
}

// Describe objetivamente los rasgos reales de la persona (evita inventar barba, lentes, etc.)
async function describePerson(base64Image, mimeType) {
  try {
    const m = genAI.getGenerativeModel({
      model: 'gemini-2.5-flash',
      generationConfig: { temperature: 0.1 }
    });
    const r = await m.generateContent([
      { text: `Analiza la foto y describe de forma objetiva y literal SOLO lo que se ve de la persona principal, para que un ilustrador la dibuje igual. Responde en español, en lista con estos puntos exactos (una línea cada uno, sin inventar nada):
- Género aparente y edad aproximada:
- Tono de piel (claro, medio, trigueño, moreno, oscuro) y subtono:
- Forma de la cara y mandíbula:
- Cabello: color, largo, estilo, volumen, línea del cabello/entradas/calvicie:
- Cejas (grosor y color) y ojos (color, forma):
- Nariz y boca/labios:
- BARBA/BIGOTE/VELLO FACIAL: escribe "NO TIENE barba ni bigote (rostro rasurado/liso)" si no se ve vello facial; si lo tiene, describe tipo, largo y densidad. Una sombra o barba de uno o dos días cuenta como "barba muy corta".
- Lentes: "SÍ lleva lentes (describe)" o "NO lleva lentes":
- Complexión (delgada, media, robusta):
- Ropa visible (prenda, color, cuello, mangas, estampados) y accesorios (gorra, collar, aretes, reloj):
- Rasgos especiales (pecas, lunares, cicatrices, arrugas, hoyuelos):` },
      { inlineData: { mimeType, data: base64Image } }
    ]);
    const t = (await r.response).text().trim();
    console.log('Ficha de rasgos: ' + t);
    return t;
  } catch (e) {
    console.error('No se pudo describir a la persona:', e.message);
    return '';
  }
}

// Normaliza la imagen generada a 3:4
async function processImage(base64Image) {
  const buf = await sharp(Buffer.from(base64Image, 'base64'))
    // 'inside': nunca recorta (antes 'cover' cortaba caras si el modelo devolvía otra proporción)
    .resize(1536, 2048, { fit: 'inside', withoutEnlargement: false })
    .png()
    .toBuffer();
  return buf.toString('base64');
}

// URL base pública (para que el QR funcione desde el celular)
function getBaseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  const host = req.get('host');
  if (/^(localhost|127\.0\.0\.1)/.test(host)) {
    const port = host.split(':')[1] || PORT;
    for (const list of Object.values(os.networkInterfaces())) {
      for (const i of list) {
        if (i.family === 'IPv4' && !i.internal) return `http://${i.address}:${port}`;
      }
    }
  }
  return `${req.protocol}://${host}`;
}

// Escenas de colaboración humano + agente
const SCENES = [
  'la persona y el agente de pie uno al lado del otro, con un pequeño espacio entre ellos, ambos sonriendo a la cámara con confianza',
  'la persona y el agente de pie lado a lado con los brazos cruzados, en pose de equipo, mirando a la cámara',
  'la persona de pie con las manos en los bolsillos y el agente a su lado haciendo la señal de paz con la mano, ambos sonriendo a la cámara',
  'la persona y el agente de pie lado a lado chocando los puños entre ellos, la persona mirando a la cámara con una sonrisa',
  'la persona de pie sonriendo a la cámara; el agente a su lado levantando el pulgar en señal de aprobación',
  'la persona y el agente de pie lado a lado chocando los cinco en alto, celebrando un logro, la persona con la cara hacia la cámara',
  'la persona sentada en un taburete alto sonriendo a la cámara; el agente de pie a su lado, relajado, con una mano en la cintura',
  'la persona de pie con una laptop abierta en las manos mirando a la cámara; el agente a su lado señalando la pantalla con entusiasmo',
  'la persona y el agente sentados lado a lado sobre una caja de madera clara, relajados, ambos mirando y sonriendo a la cámara',
  'la persona de pie saludando a la cámara con la mano levantada; el agente a su lado haciendo el mismo saludo',
  'la persona y el agente de pie lado a lado, cada uno sosteniendo una taza de café, ambos sonriendo a la cámara',
  'la persona de pie con postura segura y una sonrisa; el agente a su lado presentándola a la cámara con un gesto abierto de la mano, como diciendo "este es mi equipo"',
  'el agente de pie saludando a la cámara con la mano en alto y una gran sonrisa; la persona a su lado, también sonriendo y saludando con una mano',
  'el agente dando un pequeño salto de alegría con los brazos arriba; la persona a su lado, de pie, riéndose suavemente y celebrando con un puño en alto',
  'el agente haciendo una pose de superhéroe con las manos en la cintura y el pecho al frente; la persona a su lado en la misma pose, sonriendo a la cámara',
  'el agente caminando con paso alegre mientras saluda a la cámara; la persona caminando junto a él, a su lado, con las manos relajadas y una sonrisa',
  'el agente flexionando un brazo para presumir fuerza; la persona a su lado señalándolo y riendo con la cara hacia la cámara',
  'el agente apuntando con ambas manos hacia la persona, presentándola con orgullo; la persona de pie con los brazos relajados, sonriendo a la cámara',
  'el agente de rodillas sobre una pierna con una mano extendida hacia la persona, como ofreciendo ayuda; la persona de pie a su lado, sonriendo a la cámara'
];

// Ángulos y tomas de cámara (el rostro siempre queda visible para conservar el parecido)
const ANGLES = [
  'toma frontal a la altura de los ojos, plano americano (de los muslos hacia arriba), composición centrada',
  'toma en ángulo de 3/4 desde la izquierda, cuerpos ligeramente girados y caras hacia la cámara, plano americano',
  'toma en ángulo de 3/4 desde la derecha, cuerpos ligeramente girados y caras hacia la cámara, plano americano',
  'toma en contrapicado suave (cámara un poco por debajo, mirando hacia arriba), pose heroica, plano americano',
  'toma en picado suave (cámara un poco por arriba), ambos levantando ligeramente la vista hacia la cámara, plano medio',
  'plano medio cercano (de la cintura hacia arriba) con lente tipo retrato, caras grandes',
  'toma tipo selfie amplia con ligera perspectiva de gran angular, ambos asomándose hacia la cámara, plano medio',
  'toma dinámica con la cámara ligeramente inclinada, sensación de movimiento, plano americano',
  'toma con profundidad: la persona en primer plano y el agente medio paso detrás, a un lado y sin tapar a nadie, plano medio'
];

// Reparte las opciones como una baraja: no se repite ninguna hasta que salieron todas
function shuffledPicker(list) {
  let bag = [], last = null;
  return () => {
    if (!bag.length) {
      bag = [...list];
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
      if (bag.length > 1 && bag[bag.length - 1] === last) bag.unshift(bag.pop());
    }
    last = bag.pop();
    return last;
  };
}
const nextScene = shuffledPicker(SCENES);
const nextAngle = shuffledPicker(ANGLES);

// Fondos de estudio de la marca (generados en Google Flow), se pasan como referencia del set
const BACKDROPS = [
  { name: 'gris claro', file: path.join(__dirname, 'public', 'img', 'fondos', 'estudio-gris.jpg') },
  { name: 'beige arena', file: path.join(__dirname, 'public', 'img', 'fondos', 'estudio-beige.jpg') },
  { name: 'rosa rubor', file: path.join(__dirname, 'public', 'img', 'fondos', 'estudio-rubor.jpg') }
];

// Ruta principal
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Endpoint para generar imagen
app.post('/api/generate', upload.single('image'), async (req, res) => {
  try {
    const agentId = parseInt(req.body.agent, 10);
    if (!(agentId >= 1 && agentId <= 10)) {
      return res.status(400).json({ error: 'Debes elegir un agente' });
    }
    const agentPath = path.join(__dirname, 'public', 'agents', `agent-${agentId}.jpg`);
    const scene = nextScene();
    const angle = nextAngle();
    console.log('Pose:', scene, '| Toma:', angle);
    const backdrop = BACKDROPS[Math.floor(Math.random() * BACKDROPS.length)];
    if (!req.file) {
      return res.status(400).json({ error: 'La imagen es requerida' });
    }

    // Leer la imagen del usuario
    const imagePath = req.file.path;
    const imageData = fs.readFileSync(imagePath);
    const base64Image = imageData.toString('base64');

    // Paso previo: ficha objetiva de rasgos reales
    const [ficha, tieneBarba, rostro] = await Promise.all([
      describePerson(base64Image, req.file.mimetype),
      photoHasBeard(genAI, base64Image, req.file.mimetype),
      cropFace(genAI, imageData)
    ]);
    console.log('¿La persona tiene barba?', tieneBarba);

    const prompt = `Genera UNA sola ilustración 3D animada nueva, vertical 3:4, al estilo de la campaña "Usuarios y agentes" de monday.com y de las películas de animación 3D (tipo Pixar): ${scene}. Son compañeros de equipo (human + agent).

ESTILO — CARICATURA 3D ANIMADA, NO REALISTA:
- TODO en la imagen debe verse como el mismo universo de animación 3D: tanto la persona como el agente son personajes de caricatura 3D con el MISMO estilo visual que el agente de la IMAGEN 2 (formas suaves y redondeadas, proporciones de ADULTO estilizado (cuerpo completo de 6 a 7 cabezas de alto, cabeza solo apenas más grande de lo real, NO tipo chibi ni bebé), ojos expresivos, materiales mate tipo arcilla/vinilo, colores saturados y vibrantes, iluminación suave de estudio).
- La persona NO debe verse como fotografía: nada de piel con poros, nada de realismo fotográfico, nada de grano. Piel lisa y suave de personaje animado, cabello con volumen modelado en 3D, ropa con pliegues simples de animación.
- La persona y el agente deben parecer dibujados por el mismo estudio de animación, con la misma calidad de render, la misma luz y las mismas sombras suaves de contacto en el piso.

REGLA N.º 1 — QUE SE PAREZCA A LA PERSONA (prioridad sobre todo lo demás):
- El personaje de la persona es la versión caricatura 3D de la persona de la IMAGEN 1 y debe ser RECONOCIBLE al instante como ella.
- Conserva sus rasgos distintivos: forma de la cara y de la mandíbula, tono de piel, color y forma de los ojos, cejas, nariz, boca, peinado y color de cabello, edad aparente y complexión corporal.
${ficha ? `
FICHA DE RASGOS REALES (analizada de la IMAGEN 1; es la VERDAD y manda sobre cualquier otra cosa):
${ficha}
` : ''}
- VELLO FACIAL (muy importante): dibuja barba o bigote ÚNICAMENTE si la persona de la IMAGEN 1 los tiene realmente. Si NO tiene barba ni bigote, su rostro debe quedar COMPLETAMENTE LISO: sin barba, sin bigote, sin chivo, sin patillas largas y sin sombra de barba. NUNCA inventes ni agregues vello facial.
- LENTES, GORRAS Y ACCESORIOS: solo si los lleva en la IMAGEN 1. No agregues lentes, gorras, audífonos ni goggles que no tenga.
- El agente NO influye en los rasgos de la persona: no copies al personaje de la persona la barba, el cabello, los lentes, los audífonos, el gorro ni el tono de piel del agente.
- COLOR DE PIEL: usa EXACTAMENTE el mismo tono de piel y subtono de la IMAGEN 1 (si es piel morena, trigueña, clara, oscura, etc., debe verse igual). NO aclares ni oscurezcas la piel, NO uses el color de piel del agente ni un tono genérico.
- NO cambies el peinado, el color de cabello, el vello facial (ni lo agregues ni lo quites) ni la complexión (delgado, robusto, estatura). NO la conviertas en otra persona genérica.
- Respeta también la edad aparente, la forma de nariz, labios, ojos y cejas, y detalles como lentes, pecas, lunares o entradas del cabello.
- Las proporciones del cuerpo de la persona siguen su complexión real y son del mismo tamaño aproximado que las del agente.
- El rostro se ve de frente o en 3/4 hacia la cámara, bien iluminado y nítido, con una sonrisa natural y amable. Encuadre de 3/4 (de las rodillas o muslos hacia arriba) para que la cara se vea grande y con detalle.

ROPA EXACTA: el personaje de la persona lleva la MISMA ropa que en la IMAGEN 1: misma prenda, mismo color, mismo corte, cuello, mangas, estampados y accesorios (reloj, collares, aretes, gorra), solo estilizada en 3D. NO cambies la ropa, NO agregues chamarras, sacos ni capas. Para lo que no se ve en la foto (pantalón, zapatos) usa algo sencillo y neutro que combine (jeans oscuros y tenis).

POSICIÓN: la persona y el agente están UNO AL LADO DEL OTRO, cada uno en su espacio. NO se abrazan, NO se rodean con los brazos, NO se apoyan uno encima del otro. Solo se tocan si la escena lo pide (chocar puños o manos).

AGENTE: mantén su diseño, rostro, peinado, accesorios (audífonos, lentes), ropa, colores y estilo exactamente como en la IMAGEN 2; NO cambies su diseño. Es aproximadamente de la misma estatura que la persona. Actúa como colaborador activo y expresivo (mira, señala, gesticula, celebra), nunca como un muñeco ni un adorno.

OBJETOS: solo si la escena menciona una laptop, celular o tazas, que sean genéricos y sin logotipo. Si la escena no los menciona, no agregues objetos en las manos. Manos con 5 dedos y gestos naturales.

ESPÍRITU DE MARCA (valores de monday.com): la persona es la PROTAGONISTA y el logro es suyo; el agente está a su servicio, ayudándola a tener éxito, sin robarle el protagonismo (la persona ligeramente más al frente o más centrada). Transmite confianza, cercanía y complicidad entre ambos, y la energía de dos "constructores" creando algo juntos.

SET (limpio como estudio):
- Fondo continuo de estudio sin costuras, plano y liso, igual al de la IMAGEN 3 (${backdrop.name}). Sin paredes, sin techo, sin lámparas, sin oficina, sin decoración, sin formas gráficas.
- Atrezzo mínimo y simple solo si la escena lo pide: un taburete negro, una silla sencilla, una caja de madera o una pila de libros.
- Iluminación de estudio uniforme, brillante y limpia, con sombras suaves; alegre y fresca. Colores vibrantes.
- Formato VERTICAL 3:4, personajes centrados, con cabezas, caras y brazos nunca cortados por los bordes.

TOMA DE CÁMARA (obligatoria para esta imagen): ${angle}. Respeta este ángulo; si la pose menciona los pies o estar sentado, adapta la pose a esta toma.
ENCUADRE: plano cercano, NO cuerpo completo (no se ven pies ni zapatos). Las caras se ven GRANDES, visibles (nunca de perfil ni de espaldas) y con las cabezas completas dentro del cuadro.

SIN TEXTO, SIN LETRAS, SIN LOGOS, SIN PALABRAS en ninguna parte de la imagen.

Antes de terminar, verifica punto por punto contra la IMAGEN 1: tono de piel, cabello, lentes y sobre todo la barba (¿la persona real tiene barba? entonces sí; ¿no tiene? entonces rostro liso). ¿Se parece claramente y tiene el mismo estilo de caricatura 3D que el agente? Si algo no coincide, corrígelo.`;

    // Configurar el modelo
    const model = genAI.getGenerativeModel({
      model: "gemini-2.5-flash-image",
      generationConfig: {
        temperature: 0.4,
        responseModalities: ['IMAGE'],
        imageConfig: { aspectRatio: '3:4' }
      }
    });

    // Preparar el contenido para la API: cada imagen va precedida de su etiqueta
    const parts = [
      { text: 'IMAGEN 1 — FOTO DE LA PERSONA REAL. Su personaje de caricatura 3D debe parecerse claramente a ella (rostro, piel, cabello, vello facial solo si lo tiene, ropa):' },
      { inlineData: { mimeType: req.file.mimetype, data: base64Image } },
      { text: 'IMAGEN 2 — EL AGENTE (personaje 3D de monday.com). Mantén su diseño y usa ESTE MISMO ESTILO de animación 3D para la persona:' },
      { inlineData: { mimeType: 'image/jpeg', data: fs.readFileSync(agentPath).toString('base64') } },
      { text: `IMAGEN 3 — FONDO DE ESTUDIO (${backdrop.name}) a usar como set:` },
      { inlineData: { mimeType: 'image/jpeg', data: fs.readFileSync(backdrop.file).toString('base64') } },
      ...(rostro ? [
        { text: 'ACERCAMIENTO DEL ROSTRO de la persona de la IMAGEN 1. La cara del personaje debe ser un retrato fiel de ESTA cara: misma forma de cara, mandíbula, cachetes, ojos (tamaño y forma), cejas, nariz, boca, línea del cabello y peinado. Estiliza en 3D solo el acabado; NO agrandes los ojos, NO adelgaces la cara, NO cambies la nariz ni la boca:' },
        { inlineData: { mimeType: 'image/jpeg', data: rostro } }
      ] : []),
      { text: prompt },
      ...(tieneBarba === false ? [{ text: 'DATO CONFIRMADO: la persona de la IMAGEN 1 NO usa vello facial. Su personaje va perfectamente rasurado: mentón, mejillas y labio superior de piel lisa.' }] : []),
      { text: 'IMAGEN 1 otra vez, como referencia final del parecido y la ropa que debes respetar:' },
      { inlineData: { mimeType: req.file.mimetype, data: base64Image } }
    ];

    console.log('Generando retrato Human + Agent con Gemini 2.5...');
    
    // Generar la imagen; si la persona no usa barba y el resultado salió con barba, se vuelve a generar
    const agentBase64 = fs.readFileSync(agentPath).toString('base64');
    let generatedImageBase64 = null;
    for (let intento = 1; intento <= 3; intento++) {
      const result = await model.generateContent(parts);
      const response = await result.response;
      const imagePart = response.candidates?.[0]?.content?.parts?.find(p => p.inlineData);
      if (!imagePart) break;
      generatedImageBase64 = imagePart.inlineData.data;
      if (tieneBarba !== false || await portraitHasBeard(genAI, generatedImageBase64, agentBase64) !== true) break;
      console.log(`El retrato salió con barba (intento ${intento})`);
      if (intento === 1) {
        parts.push({ text: 'CORRECCIÓN: el intento anterior dibujó barba y está MAL. El personaje de la persona va totalmente rasurado, con mentón y labio superior de piel lisa.' });
      }
    }

    // Limpiar el archivo temporal
    fs.unlinkSync(imagePath);

    if (generatedImageBase64) {
      // Procesar imagen: centrar, recortar y agregar marca de agua
      const processedImageBase64 = await processImage(generatedImageBase64);
      
      // Guardar imagen en carpeta downloads
      const filename = `figura_${Date.now()}.png`;
      const downloadPath = path.join(__dirname, 'downloads', filename);
      const downloadDir = path.join(__dirname, 'downloads');
      
      if (!fs.existsSync(downloadDir)) {
        fs.mkdirSync(downloadDir);
      }
      
      fs.writeFileSync(downloadPath, Buffer.from(processedImageBase64, 'base64'));
      
      // Guardar en la galería privada (foto original + retrato)
      await saveToGallery(imageData, processedImageBase64, agentId);

      // Limpiar archivos antiguos
      await cleanOldFiles();
      
      // Generar URL de descarga
      const downloadUrl = `${getBaseUrl(req)}/d/${filename}`;
      console.log('URL de descarga generada:', downloadUrl);
      
      // Generar QR code
      const qrCode = await QRCode.toDataURL(downloadUrl);
      console.log('QR generado exitosamente, longitud:', qrCode.length);
      
      const response = {
        success: true,
        image: `data:image/png;base64,${processedImageBase64}`,
        downloadUrl: downloadUrl,
        qrCode: qrCode,
        message: 'Imagen generada y procesada exitosamente'
      };
      
      console.log('Respuesta enviada con QR:', !!response.qrCode);
      res.json(response);
    } else {
      res.status(500).json({
        error: 'No se pudo generar la imagen',
        details: 'La API no retornó una imagen'
      });
    }

  } catch (error) {
    console.error('Error al generar imagen:', error);
    
    // Limpiar archivo temporal en caso de error
    if (req.file && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }

    res.status(500).json({
      error: 'Error al generar la imagen',
      details: error.message
    });
  }
});

// ---------- Galería privada (quién se tomó foto) ----------
// GALLERY_DIR permite apuntar a un disco persistente (en Render, el disco normal se borra en cada deploy)
const GALLERY_DIR = process.env.GALLERY_DIR || path.join(__dirname, 'galeria');

async function saveToGallery(originalBuffer, portraitBase64, agentId) {
  try {
    fs.mkdirSync(GALLERY_DIR, { recursive: true });
    const id = Date.now();
    await sharp(originalBuffer).rotate().jpeg({ quality: 88 })
      .toFile(path.join(GALLERY_DIR, `${id}_original.jpg`));
    fs.writeFileSync(path.join(GALLERY_DIR, `${id}_retrato.png`), Buffer.from(portraitBase64, 'base64'));
    fs.writeFileSync(path.join(GALLERY_DIR, `${id}.json`), JSON.stringify({ id, agent: agentId }));
  } catch (e) {
    console.error('No se pudo guardar en la galería:', e.message);
  }
}

// Acceso con formulario de login (ADMIN_PASSWORD obligatoria; ADMIN_USER opcional, por defecto "admin")
const SESSION_SECRET = crypto.randomBytes(32);
const SESSION_HOURS = 8;
const loginFails = new Map(); // freno contra intentos repetidos

const sign = (v) => crypto.createHmac('sha256', SESSION_SECRET).update(v).digest('hex');
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
function hasSession(req) {
  const m = /(?:^|;\s*)gal=(\d+)\.([a-f0-9]+)/.exec(req.headers.cookie || '');
  return !!m && Number(m[1]) > Date.now() && safeEqual(m[2], sign(m[1]));
}
function sessionCookie(req, value, maxAge) {
  const secure = (req.headers['x-forwarded-proto'] || req.protocol).startsWith('https') ? '; Secure' : '';
  return `gal=${value}; Path=/galeria; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}
function loginPage(error = '') {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Acceso · Galería</title><meta property="og:type" content="website"><meta property="og:title" content="Galería · Human + Agent"><meta property="og:description" content="Meet Your New Teammate"><meta property="og:image" content="https://monday-foto.onrender.com/img/og.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image"><link rel="icon" type="image/png" href="/img/monday-icon.png">
<style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:16px;background:#f5f6f8;color:#181b34;font-family:system-ui,sans-serif}
form{background:#fff;padding:28px;border-radius:18px;box-shadow:0 10px 30px rgba(24,27,52,.1);width:100%;max-width:340px;text-align:center}
img{height:40px}h1{font-size:1.2rem}label{display:block;text-align:left;font-size:.85rem;font-weight:600;margin-top:12px}
input{width:100%;padding:12px;margin-top:4px;border:1px solid #d0d4e4;border-radius:10px;font-size:1rem}
button{width:100%;margin-top:20px;padding:13px;border:0;border-radius:50px;background:#6161ff;color:#fff;font-size:1rem;font-weight:600;cursor:pointer}
.error{color:#d83a52;font-size:.9rem}</style></head><body>
<form method="post" action="/galeria/login"><img src="/img/monday-logo-dark.png" alt="monday.com"><h1>Galería de fotos</h1>
${error ? `<p class="error">${error}</p>` : ''}
<label>Usuario<input name="usuario" autocomplete="username" required></label>
<label>Contraseña<input name="password" type="password" autocomplete="current-password" required></label>
<button>Entrar</button></form></body></html>`;
}
function adminAuth(req, res, next) {
  if (!process.env.ADMIN_PASSWORD) return res.status(503).send('Galeria desactivada: configura la variable ADMIN_PASSWORD.');
  if (hasSession(req)) return next();
  res.set('Cache-Control', 'no-store').status(401).send(loginPage());
}

app.post('/galeria/login', express.urlencoded({ extended: false }), (req, res) => {
  const pass = process.env.ADMIN_PASSWORD;
  if (!pass) return res.status(503).send('Galeria desactivada: configura la variable ADMIN_PASSWORD.');
  const ip = req.headers['cf-connecting-ip'] || req.ip;
  const prev = loginFails.get(ip);
  const fails = prev && prev.until > Date.now() ? prev : { n: 0, until: Date.now() + 15 * 60 * 1000 };
  if (fails.n >= 10) return res.status(429).send(loginPage('Demasiados intentos. Espera 15 minutos.'));
  const userOk = safeEqual((req.body.usuario || '').trim().toLowerCase(), (process.env.ADMIN_USER || 'admin').toLowerCase());
  const passOk = safeEqual(req.body.password || '', pass);
  if (!userOk || !passOk) {
    fails.n++;
    loginFails.set(ip, fails);
    return res.status(401).send(loginPage('Usuario o contraseña incorrectos'));
  }
  loginFails.delete(ip);
  const exp = String(Date.now() + SESSION_HOURS * 3600 * 1000);
  res.set('Set-Cookie', sessionCookie(req, `${exp}.${sign(exp)}`, SESSION_HOURS * 3600)).redirect(303, '/galeria');
});

app.post('/galeria/salir', (req, res) => {
  res.set('Set-Cookie', sessionCookie(req, '', 0)).redirect(303, '/galeria');
});

app.get('/galeria', adminAuth, (req, res) => {
  const items = (fs.existsSync(GALLERY_DIR) ? fs.readdirSync(GALLERY_DIR) : [])
    .filter(f => /^\d+\.json$/.test(f))
    .sort().reverse()
    .map(f => {
      try { return JSON.parse(fs.readFileSync(path.join(GALLERY_DIR, f), 'utf8')); } catch { return null; }
    })
    .filter(Boolean);
  const cards = items.map(({ id, agent }) => {
    const fecha = new Date(Number(id)).toLocaleString('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'medium', timeStyle: 'short' });
    const fig = (tipo, label) => `<figure data-tipo="${tipo.split('.')[0]}"><label class="sel"><input type="checkbox" name="f" value="${Number(id)}_${tipo}"> Elegir</label><a href="/galeria/foto/${Number(id)}_${tipo}" target="_blank"><img loading="lazy" src="/galeria/foto/${Number(id)}_${tipo}" alt="${label}"></a><a class="dl" href="/galeria/foto/${Number(id)}_${tipo}?descargar=1">Descargar ${label.toLowerCase()}</a></figure>`;
    return `<article><div class="fotos">${fig('original.jpg', 'Foto')}${fig('retrato.png', 'Retrato')}</div><p>${fecha} · Agente ${Number(agent)}</p></article>`;
  }).join('');
  res.set('Cache-Control', 'no-store').send(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Galería · Human + Agent</title><link rel="icon" type="image/png" href="/img/monday-icon.png">
<style>body{margin:0;padding:16px;background:#f5f6f8;color:#181b34;font-family:system-ui,sans-serif}h1{margin:0 0 16px;font-size:1.4rem}
main{display:grid;gap:14px;grid-template-columns:repeat(auto-fill,minmax(280px,1fr))}article{background:#fff;border-radius:14px;padding:10px;box-shadow:0 4px 14px rgba(0,0,0,.07)}
.fotos{display:grid;grid-template-columns:1fr 1fr;gap:8px}figure{margin:0}a.dl{display:block;margin-top:6px;padding:8px 4px;border-radius:50px;background:#6161ff;color:#fff;text-decoration:none;font-size:.8rem;font-weight:600;text-align:center}header{display:flex;justify-content:space-between;align-items:center;margin-bottom:16px}header h1{margin:0}[hidden]{display:none!important}nav{display:flex;flex-wrap:wrap;gap:10px;justify-content:space-between;margin-bottom:16px}.grupo{display:flex;flex-wrap:wrap;gap:8px}nav button{padding:9px 14px;border:2px solid #6161ff;border-radius:50px;background:#fff;color:#6161ff;font-weight:600;cursor:pointer}nav button.activo,nav button.lleno{background:#6161ff;color:#fff}nav button:disabled{opacity:.45;cursor:default}.sel{display:flex;gap:6px;align-items:center;font-size:.8rem;padding:4px 0;cursor:pointer}header button{padding:8px 18px;border:2px solid #6161ff;border-radius:50px;background:#fff;color:#6161ff;font-weight:600;cursor:pointer}
img{width:100%;aspect-ratio:3/4;object-fit:contain;background:#eef0f3;border-radius:8px;display:block}p{margin:8px 0 0;font-size:.9rem;font-weight:600}</style></head>
<body><header><h1>Galería (${items.length})</h1><form method="post" action="/galeria/salir"><button>Salir</button></form></header><form method="post" action="/galeria/descargar" id="descargas">
<nav><span class="grupo"><button type="button" class="filtro activo" data-filtro="todo">Todo</button><button type="button" class="filtro" data-filtro="original">Fotos de personas</button><button type="button" class="filtro" data-filtro="retrato">Retratos generados</button></span>
<span class="grupo"><button type="button" id="marcar">Seleccionar todas</button><button name="modo" value="seleccion" id="bajarSel" disabled>Descargar seleccionadas (0)</button><button name="modo" value="todo" class="lleno">Descargar todo</button></span></nav>
<input type="hidden" name="filtro" id="filtro" value="todo">
<main>${cards || '<p>Todavía no hay fotos.</p>'}</main></form>
<script>
const $$ = (q) => [...document.querySelectorAll(q)];
const visibles = () => $$('figure input').filter(i => !i.closest('figure').hidden);
function contar() {
  const n = $$('figure input:checked').length, b = document.getElementById('bajarSel');
  b.textContent = 'Descargar seleccionadas (' + n + ')'; b.disabled = !n;
  document.getElementById('marcar').textContent = visibles().length && visibles().every(i => i.checked) ? 'Quitar selección' : 'Seleccionar todas';
}
$$('.filtro').forEach(b => b.onclick = () => {
  const f = b.dataset.filtro;
  document.getElementById('filtro').value = f;
  $$('.filtro').forEach(x => x.classList.toggle('activo', x === b));
  $$('figure').forEach(g => { g.hidden = f !== 'todo' && g.dataset.tipo !== f; if (g.hidden) g.querySelector('input').checked = false; });
  $$('.fotos').forEach(d => d.style.gridTemplateColumns = f === 'todo' ? '' : '1fr');
  contar();
});
document.getElementById('marcar').onclick = () => { const v = visibles(), on = !v.every(i => i.checked); v.forEach(i => i.checked = on); contar(); };
document.getElementById('descargas').addEventListener('change', contar);
contar();
</script></body></html>`);
});

// Descarga en ZIP: las seleccionadas o todas (respetando el filtro)
app.post('/galeria/descargar', adminAuth, express.urlencoded({ extended: false, limit: '2mb', parameterLimit: 20000 }), async (req, res) => {
  const valid = /^\d+_(original\.jpg|retrato\.png)$/;
  let names;
  if (req.body.modo === 'todo') {
    const tipo = ['original', 'retrato'].includes(req.body.filtro) ? req.body.filtro : '';
    names = (fs.existsSync(GALLERY_DIR) ? fs.readdirSync(GALLERY_DIR) : []).filter(n => !tipo || n.includes(`_${tipo}.`));
  } else {
    names = [].concat(req.body.f || []);
  }
  const files = [...new Set(names)]
    .filter(n => valid.test(n) && fs.existsSync(path.join(GALLERY_DIR, n)))
    .sort()
    .map(n => ({ name: n, path: path.join(GALLERY_DIR, n) }));
  if (!files.length) return res.redirect(303, '/galeria');
  res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="fotos_${Date.now()}.zip"`, 'Cache-Control': 'no-store' });
  try {
    await sendZip(res, files);
  } catch (e) {
    console.error('Error al crear el ZIP:', e.message);
    res.destroy();
  }
});

app.get('/galeria/foto/:name', adminAuth, (req, res) => {
  const name = path.basename(req.params.name);
  const file = path.resolve(GALLERY_DIR, name);
  if (!/^\d+_(original\.jpg|retrato\.png)$/.test(name) || !fs.existsSync(file)) return res.status(404).send('No encontrada');
  res.set('Cache-Control', 'private, no-store');
  if (req.query.descargar) return res.download(file);
  res.sendFile(file);
});

// Página móvil de descarga (destino del QR)
app.get('/d/:filename', (req, res) => {
  const f = path.basename(req.params.filename);
  if (!/^figura_\d+\.png$/.test(f) || !fs.existsSync(path.join(__dirname, 'downloads', f))) {
    return res.status(404).send('Imagen no encontrada');
  }
  res.send(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Tu retrato Human + Agent</title><meta property="og:type" content="website"><meta property="og:title" content="Tu retrato Human + Agent"><meta property="og:description" content="Meet Your New Teammate"><meta property="og:image" content="https://monday-foto.onrender.com/img/og.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image">
<style>
@font-face{font-family:Poppins;font-weight:500;src:url(/fonts-poppins/Poppins-Medium.ttf)}
@font-face{font-family:Poppins;font-weight:600;src:url(/fonts-poppins/Poppins-SemiBold.ttf)}
@font-face{font-family:Poppins;font-weight:700;src:url(/fonts-poppins/Poppins-Bold.ttf)}body{margin:0;background:#f5f6f8;font-family:Poppins,sans-serif;display:flex;flex-direction:column;align-items:center;min-height:100vh}
header{width:100%;background:#fff;padding:14px 18px;font-weight:700;font-size:1.2rem;color:#181b34;box-sizing:border-box;border-bottom:1px solid #eee}
header span{color:#00ca72}.card{margin:18px;background:#fff;border-radius:16px;padding:12px;box-shadow:0 4px 18px rgba(0,0,0,.08);max-width:420px;width:calc(100% - 36px);box-sizing:border-box}
img{width:100%;border-radius:10px;display:block}
a.btn{display:flex;align-items:center;justify-content:center;gap:8px;background:#6161ff;color:#fff;text-decoration:none;padding:14px;border-radius:10px;font-weight:600;margin-top:14px}</style></head>
<link rel="icon" type="image/png" href="/img/monday-icon.png">
<body><header><img src="/img/monday-logo-dark.png" alt="monday.com" style="height:34px;width:auto;display:block;margin:0 auto"></header>
<div class="card"><img src="/downloads/${f}" alt="Tu retrato">
<a class="btn" href="/download/${f}" download>⬇ Descargar imagen</a></div></body></html>`);
});

// Endpoint de salud
app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'OK', 
    message: 'Human + Agent Portrait API está funcionando',
    hasApiKey: !!process.env.GOOGLE_API_KEY
  });
});

// Endpoint para servir archivos de descarga
app.get('/download/:filename', (req, res) => {
  const filename = req.params.filename;
  const filePath = path.join(__dirname, 'downloads', filename);
  
  if (fs.existsSync(filePath)) {
    res.download(filePath);
  } else {
    res.status(404).json({ error: 'Archivo no encontrado' });
  }
});

app.listen(PORT, () => {
  console.log(`🚀 Servidor corriendo en http://localhost:${PORT}`);
  console.log(`🤖 Human + Agent Portrait está listo`);
  
  if (!process.env.GOOGLE_API_KEY) {
    console.warn('⚠️  ADVERTENCIA: No se encontró GOOGLE_API_KEY en el archivo .env');
  }
});
