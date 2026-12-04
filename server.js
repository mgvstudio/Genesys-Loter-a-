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
import { armarCarta } from './carta.js';
import crypto from 'crypto';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

// GALLERY_DIR apunta a un disco persistente (en Render, el disco normal se borra en cada deploy).
// Si está definida, las cartas de la pantalla también se guardan en ese disco.
const GALLERY_DIR = process.env.GALLERY_DIR || path.join(__dirname, 'galeria');
const DOWNLOADS_DIR = path.join(process.env.GALLERY_DIR || __dirname, 'downloads');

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
app.use('/downloads', express.static(DOWNLOADS_DIR));

// Inicializar Gemini AI
const genAI = new GoogleGenerativeAI(process.env.GOOGLE_API_KEY);

// Función para limpiar archivos antiguos (mantener solo 30)
async function cleanOldFiles() {
  try {
    const downloadDir = DOWNLOADS_DIR;
    if (!fs.existsSync(downloadDir)) return;
    
    const files = fs.readdirSync(downloadDir)
      .filter(file => file.startsWith('carta_') && file.endsWith('.png'))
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

const CARTAS = JSON.parse(fs.readFileSync(path.join(__dirname, 'public', 'cartas.json'), 'utf8'));

// Ruta principal
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Endpoint para generar la carta
app.post('/api/generate', upload.single('image'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'La imagen es requerida' });
    }
    const carta = CARTAS.find(c => c.id === Number(req.body.carta));
    if (!carta) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: 'Debes elegir tu carta' });
    }

    const imagePath = req.file.path;
    const imageData = fs.readFileSync(imagePath);
    const base64Image = imageData.toString('base64');

    // Paso previo: revisar barba y recortar el rostro
    const [tieneBarba, rostro] = await Promise.all([
      photoHasBeard(genAI, base64Image, req.file.mimetype),
      cropFace(genAI, imageData)
    ]);

    const fondo = fs.readFileSync(path.join(__dirname, 'public', 'img', 'fondos', `${carta.fondo}.jpg`)).toString('base64');

    const prompt = `Genera UNA sola ilustración vertical 3:4 para una carta de lotería mexicana con el retrato de la persona de la IMAGEN 1.

ESTILO (obligatorio): LOTERÍA MEXICANA RETRO, como las cartas clásicas impresas de mediados del siglo XX: retrato pintado a mano en gouache y litografía antigua, volumen y proporciones naturales de adulto, pinceladas y grano de imprenta, contorno fino, tintas planas algo desgastadas, colores cálidos ligeramente desvaídos, textura de cartón envejecido. NO es dibujo animado, caricatura, anime ni 3D (nada de ojos agrandados ni piel plástica) y tampoco una fotografía. El fondo mantiene el diseño de la IMAGEN 2 con ese mismo acabado impreso retro.

REGLA PRINCIPAL, EL PARECIDO (por encima del estilo):
- La cara debe ser la MISMA persona de la foto, reconocible al instante por quien la conoce. Usa el acercamiento del rostro como referencia exacta.
- Como en un buen retrato pintado, conserva y reconoce: proporciones y forma de cara, cachetes y mandíbula, distancia entre ojos, forma de ojos, párpados y cejas, nariz, labios, dientes y sonrisa, orejas, línea y peinado del cabello, tono de piel, edad y complexión.
- NO embellezcas, NO adelgaces, NO rejuvenezcas, NO aclares la piel y NO suavices arrugas, lunares ni marcas.
- Barba, bigote, lentes, gorra y accesorios: solo los de la foto, con la misma forma y densidad. No inventes ninguno.
- El nombre de la carta es "${carta.nombre}"; no cambies sus rasgos para expresarlo.

ROPA: la misma prenda y colores de la foto; puedes añadir detalles bordados florales discretos.

COMPOSICIÓN: medio cuerpo, el torso llega sólido hasta el borde inferior (sin desvanecidos ni viñetas), centrado, mirando a la cámara. POSE Y DETALLE PROPIOS DE ESTA CARTA: ${carta.escena}. La forma principal del fondo (estrella, corazón, luna, rombo, abanico o corona) debe seguir reconocible alrededor del personaje. La cabeza queda en el centro del fondo, completa dentro del cuadro, dejando libre la esquina superior izquierda.

FONDO: usa fielmente el diseño de la IMAGEN 2 (sus adornos, colores y composición), a sangre completa, sin marco ni borde.

SIN TEXTO, SIN LETRAS, SIN NÚMEROS y SIN LOGOS.`;

    const model = genAI.getGenerativeModel({
      model: process.env.IMAGE_MODEL || 'gemini-3-pro-image',
      generationConfig: { temperature: 0.4, responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '3:4' } }
    });

    const parts = [
      { text: 'IMAGEN 1, FOTO DE LA PERSONA REAL:' },
      { inlineData: { mimeType: req.file.mimetype, data: base64Image } },
      { text: 'IMAGEN 2, FONDO DE LA CARTA:' },
      { inlineData: { mimeType: 'image/jpeg', data: fondo } },
      ...(rostro ? [
        { text: 'ACERCAMIENTO DEL ROSTRO de la persona de la IMAGEN 1. La cara del retrato debe ser exactamente ESTA cara:' },
        { inlineData: { mimeType: 'image/jpeg', data: rostro } }
      ] : []),
      { text: prompt },
      ...(tieneBarba === false ? [{ text: 'DATO CONFIRMADO: la persona NO usa vello facial. Mentón, mejillas y labio superior de piel lisa.' }] : [])
    ];

    console.log('Generando carta:', carta.nombre);

    // Si la persona no usa barba y el resultado salió con barba, se vuelve a generar
    let generatedImageBase64 = null;
    for (let intento = 1; intento <= 3; intento++) {
      const result = await model.generateContent(parts);
      const response = await result.response;
      // el modelo puede mandar borradores (thought): se usa la imagen final
      const imagePart = response.candidates?.[0]?.content?.parts?.filter(p => p.inlineData && !p.thought).pop();
      if (!imagePart) break;
      generatedImageBase64 = imagePart.inlineData.data;
      if (tieneBarba !== false || await portraitHasBeard(genAI, generatedImageBase64) !== true) break;
      console.log(`El retrato salió con barba (intento ${intento})`);
      if (intento === 1) parts.push({ text: 'CORRECCIÓN: el intento anterior dibujó barba y está MAL. Rostro totalmente rasurado.' });
    }

    // Limpiar el archivo temporal
    fs.unlinkSync(imagePath);

    if (generatedImageBase64) {
      const cardBuffer = await armarCarta(Buffer.from(generatedImageBase64, 'base64'), carta);
      const processedImageBase64 = cardBuffer.toString('base64');
      
      // Guardar imagen en carpeta downloads
      const filename = `carta_${Date.now()}.png`;
      const downloadPath = path.join(DOWNLOADS_DIR, filename);
      const downloadDir = DOWNLOADS_DIR;
      
      if (!fs.existsSync(downloadDir)) {
        fs.mkdirSync(downloadDir, { recursive: true });
      }
      
      fs.writeFileSync(downloadPath, Buffer.from(processedImageBase64, 'base64'));
      
      // Guardar en la galería privada (foto original + retrato)
      await saveToGallery(imageData, processedImageBase64, carta.id);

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

async function saveToGallery(originalBuffer, portraitBase64, cartaId) {
  try {
    fs.mkdirSync(GALLERY_DIR, { recursive: true });
    const id = Date.now();
    await sharp(originalBuffer).rotate().jpeg({ quality: 88 })
      .toFile(path.join(GALLERY_DIR, `${id}_original.jpg`));
    fs.writeFileSync(path.join(GALLERY_DIR, `${id}_retrato.png`), Buffer.from(portraitBase64, 'base64'));
    fs.writeFileSync(path.join(GALLERY_DIR, `${id}.json`), JSON.stringify({ id, carta: cartaId }));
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
<meta name="robots" content="noindex"><link rel="icon" type="image/png" href="/img/favicon.png"><title>Acceso · Galería</title><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:16px;background:#ffffff;color:#1d1a24;font-family:system-ui,sans-serif}
form{background:#f7f5f2;padding:28px;border-radius:18px;box-shadow:0 10px 30px rgba(24,27,52,.1);width:100%;max-width:340px;text-align:center}
img{height:40px}h1{font-size:1.2rem}label{display:block;text-align:left;font-size:.85rem;font-weight:600;margin-top:12px}
input{background:#fff;color:#000;width:100%;padding:12px;margin-top:4px;border:1px solid #d6d0c8;border-radius:10px;font-size:1rem}
button{width:100%;margin-top:20px;padding:13px;border:0;border-radius:50px;background:#ff4f1f;color:#fff;font-size:1rem;font-weight:600;cursor:pointer}
.error{color:#d83a52;font-size:.9rem}</style></head><body>
<form method="post" action="/galeria/login"><img src="/img/genesys.svg" alt="Genesys"><h1>Galería de fotos</h1>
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
  const cards = items.map(({ id, carta }) => {
    const fecha = new Date(Number(id)).toLocaleString('es-MX', { timeZone: 'America/Mexico_City', dateStyle: 'medium', timeStyle: 'short' });
    const fig = (tipo, label) => !fs.existsSync(path.join(GALLERY_DIR, `${Number(id)}_${tipo}`)) ? '' : `<figure data-tipo="${tipo.split('.')[0]}"><label class="sel"><input type="checkbox" name="f" value="${Number(id)}_${tipo}"> Elegir</label><a href="/galeria/foto/${Number(id)}_${tipo}" target="_blank"><img loading="lazy" src="/galeria/foto/${Number(id)}_${tipo}" alt="${label}"></a><a class="dl" href="/galeria/foto/${Number(id)}_${tipo}?descargar=1">Descargar ${label.toLowerCase()}</a><button type="button" class="borrar" data-f="${Number(id)}_${tipo}">Borrar ${label.toLowerCase()}</button></figure>`;
    return `<article><div class="fotos">${fig('original.jpg', 'Foto')}${fig('retrato.png', 'Retrato')}</div><p>${fecha} · ${CARTAS.find(c => c.id === Number(carta))?.nombre || ''}</p></article>`;
  }).join('');
  res.set('Cache-Control', 'no-store').send(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><link rel="icon" type="image/png" href="/img/favicon.png"><title>Galería · Lotería de los Recuerdos</title><style>body{margin:0;padding:16px;background:#ffffff;color:#1d1a24;font-family:system-ui,sans-serif}h1{margin:0 0 16px;font-size:1.4rem}
main{display:grid;gap:14px;grid-template-columns:repeat(auto-fill,minmax(280px,1fr))}article{background:#f7f5f2;border-radius:14px;padding:10px;box-shadow:0 4px 14px rgba(0,0,0,.07)}
.fotos{display:grid;grid-template-columns:1fr 1fr;gap:8px}figure{margin:0}a.dl{display:block;margin-top:6px;padding:8px 4px;border-radius:50px;background:#ff4f1f;color:#fff;text-decoration:none;font-size:.8rem;font-weight:600;text-align:center}header{display:flex;justify-content:space-between;align-items:center;margin-bottom:16px}header h1{margin:0}[hidden]{display:none!important}nav{display:flex;flex-wrap:wrap;gap:10px;justify-content:space-between;margin-bottom:16px}.grupo{display:flex;flex-wrap:wrap;gap:8px}nav button{padding:9px 14px;border:2px solid #ff4f1f;border-radius:50px;background:#f7f5f2;color:#ff4f1f;font-weight:600;cursor:pointer}nav button.activo,nav button.lleno{background:#ff4f1f;color:#fff}nav button:disabled{opacity:.45;cursor:default}.borrar{width:100%;margin-top:6px;padding:7px 4px;border:2px solid #c1121f;border-radius:50px;background:#fff;color:#c1121f;font-size:.8rem;font-weight:600;cursor:pointer}nav #borrarSel{border-color:#c1121f;color:#c1121f}dialog{margin:auto;border:0;border-radius:18px;padding:24px;width:min(90vw,360px);text-align:center;box-shadow:0 20px 60px #0004}dialog::backdrop{background:#000a}dialog div{display:flex;gap:10px;justify-content:center;margin-top:18px}dialog button{padding:10px 22px;border:2px solid #ff4f1f;border-radius:50px;background:#fff;color:#ff4f1f;font-weight:600;cursor:pointer}dialog #si{background:#ff4f1f;color:#fff}dialog.peligro #si{background:#c1121f;border-color:#c1121f}.sel{display:flex;gap:6px;align-items:center;font-size:.8rem;padding:4px 0;cursor:pointer}header button{padding:8px 18px;border:2px solid #ff4f1f;border-radius:50px;background:#f7f5f2;color:#ff4f1f;font-weight:600;cursor:pointer}
img{width:100%;aspect-ratio:3/4;object-fit:contain;background:#eeeae4;border-radius:8px;display:block}p{margin:8px 0 0;font-size:.9rem;font-weight:600}</style></head>
<body><header><h1>Galería (${items.length})</h1><form method="post" action="/galeria/salir"><button>Salir</button></form></header><form method="post" action="/galeria/descargar" id="descargas">
<nav><span class="grupo"><button type="button" class="filtro activo" data-filtro="todo">Todo</button><button type="button" class="filtro" data-filtro="original">Fotos de personas</button><button type="button" class="filtro" data-filtro="retrato">Retratos generados</button></span>
<span class="grupo"><button type="button" id="marcar">Seleccionar todas</button><button name="modo" value="seleccion" id="bajarSel" disabled>Descargar seleccionadas (0)</button><button type="button" id="borrarSel" disabled>Borrar seleccionadas (0)</button><button name="modo" value="todo" class="lleno">Descargar todo</button></span></nav>
<input type="hidden" name="filtro" id="filtro" value="todo">
<main>${cards || '<p>Todavía no hay fotos.</p>'}</main></form>
<dialog id="modal"><p id="pregunta"></p><div><button type="button" id="no">Cancelar</button><button type="button" id="si">Aceptar</button></div></dialog>
<script>
const $$ = (q) => [...document.querySelectorAll(q)];
const visibles = () => $$('figure input').filter(i => !i.closest('figure').hidden);
function contar() {
  const n = $$('figure input:checked').length, b = document.getElementById('bajarSel');
  b.textContent = 'Descargar seleccionadas (' + n + ')'; b.disabled = !n;
  const x = document.getElementById('borrarSel');
  x.textContent = 'Borrar seleccionadas (' + n + ')'; x.disabled = !n;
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
// Toda descarga o borrado se confirma en el modal
const modal = document.getElementById('modal'), form = document.getElementById('descargas');
let accion;
function confirmar(texto, hacer, peligro) {
  document.getElementById('pregunta').textContent = texto;
  modal.classList.toggle('peligro', !!peligro);
  accion = hacer; modal.showModal();
}
document.getElementById('no').onclick = () => modal.close();
document.getElementById('si').onclick = () => { modal.close(); accion(); };
async function borrar(nombres) {
  const r = await fetch('/galeria/borrar', { method: 'POST', body: new URLSearchParams(nombres.map(n => ['f', n])) });
  if (!r.ok) alert('No se pudo borrar. Vuelve a entrar e inténtalo de nuevo.');
  location.reload();
}
const pedirBorrado = nombres => confirmar('¿Borrar ' + (nombres.length === 1 ? 'esta foto' : nombres.length + ' fotos') + '? No se puede deshacer. Los retratos también salen de la pantalla y su QR deja de funcionar.', () => borrar(nombres), true);
$$('.borrar').forEach(b => b.onclick = () => pedirBorrado([b.dataset.f]));
document.getElementById('borrarSel').onclick = () => pedirBorrado($$('figure input:checked').map(i => i.value));
$$('a.dl').forEach(a => a.onclick = e => { e.preventDefault(); confirmar('¿Descargar esta foto?', () => { location.href = a.href; }); });
form.onsubmit = e => {
  e.preventDefault();
  const modo = e.submitter.value;
  confirmar(modo === 'todo' ? '¿Descargar todas las fotos?' : '¿Descargar las fotos seleccionadas?', () => {
    let h = form.querySelector('input[name=modo]');
    if (!h) { h = document.createElement('input'); h.type = 'hidden'; h.name = 'modo'; form.appendChild(h); }
    h.value = modo; form.submit();
  });
};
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

// Borrar fotos de la galería; un retrato borrado también se quita de la pantalla
app.post('/galeria/borrar', adminAuth, express.urlencoded({ extended: false, limit: '2mb', parameterLimit: 20000 }), (req, res) => {
  const names = [].concat(req.body.f || []).filter(n => /^\d+_(original\.jpg|retrato\.png)$/.test(n));
  const downloads = DOWNLOADS_DIR;
  try {
    for (const name of names) {
      const file = path.join(GALLERY_DIR, name);
      if (!fs.existsSync(file)) continue;
      if (name.endsWith('_retrato.png') && fs.existsSync(downloads)) {
        const retrato = fs.readFileSync(file);
        for (const d of fs.readdirSync(downloads).filter(d => /^carta_\d+\.png$/.test(d))) {
          if (retrato.equals(fs.readFileSync(path.join(downloads, d)))) fs.unlinkSync(path.join(downloads, d));
        }
      }
      fs.unlinkSync(file);
      const id = name.split('_')[0];
      if (!['original.jpg', 'retrato.png'].some(t => fs.existsSync(path.join(GALLERY_DIR, `${id}_${t}`)))) {
        fs.rmSync(path.join(GALLERY_DIR, `${id}.json`), { force: true });
      }
    }
    res.sendStatus(204);
  } catch (e) {
    console.error('Error al borrar:', e.message);
    res.sendStatus(500);
  }
});

// Página móvil de descarga (destino del QR)
app.get('/d/:filename', (req, res) => {
  const f = path.basename(req.params.filename);
  if (!/^carta_\d+\.png$/.test(f) || !fs.existsSync(path.join(DOWNLOADS_DIR, f))) {
    return res.status(404).send('Imagen no encontrada');
  }
  res.send(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" type="image/png" href="/img/favicon.png"><title>Tu carta · La Lotería de los Recuerdos</title>
<style>
@font-face{font-family:Roboto;font-weight:500;src:url(/fonts/Roboto-Medium.ttf)}
@font-face{font-family:Roboto;font-weight:700;src:url(/fonts/Roboto-Bold.ttf)}body{margin:0;background:#ffffff;font-family:Roboto,sans-serif;display:flex;flex-direction:column;align-items:center;min-height:100vh}
header{width:100%;background:#fff;padding:14px 18px;font-weight:700;font-size:1.2rem;color:#1d1a24;box-sizing:border-box;border-bottom:1px solid #e5e0d8}
.card{margin:18px;background:#f7f5f2;border-radius:16px;padding:12px;box-shadow:0 4px 18px rgba(0,0,0,.08);max-width:420px;width:calc(100% - 36px);box-sizing:border-box}
img{width:100%;border-radius:10px;display:block}
a.btn{display:flex;align-items:center;justify-content:center;gap:8px;background:#ff4f1f;color:#fff;text-decoration:none;padding:14px;border-radius:10px;font-weight:600;margin-top:14px}</style></head>
<body><header><img src="/img/genesys.svg" alt="Genesys" style="height:34px;width:auto;display:block;margin:0 auto"></header>
<div class="card"><img src="/downloads/${f}" alt="Tu carta">
<a class="btn" href="/download/${f}" download>⬇ Descargar imagen</a></div></body></html>`);
});

// Pantalla principal: las cartas que se van creando
app.get('/pantalla', (req, res) => res.sendFile(path.join(__dirname, 'public', 'pantalla.html')));
// QR de descarga de cada carta, para la pantalla del evento
app.get('/qr/:filename', async (req, res) => {
  const f = req.params.filename;
  if (!/^carta_\d+\.png$/.test(f) || !fs.existsSync(path.join(DOWNLOADS_DIR, f))) return res.sendStatus(404);
  res.type('png').send(await QRCode.toBuffer(`${getBaseUrl(req)}/d/${f}`, { width: 400, margin: 2 }));
});

app.get('/api/cartas', (req, res) => {
  const dir = DOWNLOADS_DIR;
  const list = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter(f => /^carta_\d+\.png$/.test(f)).sort().reverse();
  res.set('Cache-Control', 'no-store').json(list.map(f => `/downloads/${f}`));
});

// Endpoint de salud
app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'OK', 
    message: 'Lotería de los Recuerdos funcionando',
    hasApiKey: !!process.env.GOOGLE_API_KEY
  });
});

// Endpoint para servir archivos de descarga
app.get('/download/:filename', (req, res) => {
  const filename = path.basename(req.params.filename);
  const filePath = path.join(DOWNLOADS_DIR, filename);
  
  if (/^carta_\d+\.png$/.test(filename) && fs.existsSync(filePath)) {
    res.download(filePath);
  } else {
    res.status(404).json({ error: 'Archivo no encontrado' });
  }
});

app.listen(PORT, () => {
  console.log(`🚀 Servidor corriendo en http://localhost:${PORT}`);
  console.log(`🤖 La Lotería de los Recuerdos está lista (pantalla: /pantalla)`);
  
  if (!process.env.GOOGLE_API_KEY) {
    console.warn('⚠️  ADVERTENCIA: No se encontró GOOGLE_API_KEY en el archivo .env');
  }
});
