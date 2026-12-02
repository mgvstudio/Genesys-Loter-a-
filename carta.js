// Arma la carta final: marco, ilustración, número y placa con el nombre (texto por código, sin faltas)
import sharp from 'sharp';
import path from 'path';
import { fileURLToPath } from 'url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const FONT = path.join(dir, 'public', 'fonts', 'Roboto-Black.ttf');
const PLACAS = { amarillo: '#ffe3b3', azul: '#dcd9f2', rosa: '#ffd3e0', verde: '#ffe9bd', naranja: '#ffdcc2', rojo: '#ffd2c4' };

const texto = (t, color, width, height) => sharp({
  text: { text: `<span foreground="${color}">${t}</span>`, font: 'Roboto Black', fontfile: FONT, width, height, rgba: true }
}).png().toBuffer({ resolveWithObject: true });

export async function armarCarta(arte, carta) {
  const ilustracion = await sharp(arte).resize(1140, 1520, { fit: 'cover', position: 'top' }).png().toBuffer();
  const nombre = await texto(carta.nombre.toUpperCase(), '#1d1a24', 980, 90);
  const numero = await texto(String(carta.id).padStart(2, '0'), '#1d1a24', 150, 80);
  const base = Buffer.from(`<svg width="1200" height="1760" xmlns="http://www.w3.org/2000/svg">
    <rect width="1200" height="1760" rx="40" fill="#fff8ec"/>
    <rect x="30" y="1550" width="1140" height="180" rx="10" fill="${PLACAS[carta.color]}"/></svg>`);
  // adorno de la esquina y halo claro para que el número se lea sobre el fondo
  const petalos = [0, 45, 90, 135, 180, 225, 270, 315]
    .map(g => `<ellipse cx="1088" cy="82" rx="9" ry="22" fill="#fff8ec" transform="rotate(${g} 1088 112)"/>`).join('');
  const adornos = Buffer.from(`<svg width="1200" height="1760" xmlns="http://www.w3.org/2000/svg">
    <defs><radialGradient id="h"><stop offset="55%" stop-color="#fff8ec" stop-opacity=".92"/><stop offset="100%" stop-color="#fff8ec" stop-opacity="0"/></radialGradient></defs>
    <circle cx="118" cy="112" r="105" fill="url(#h)"/>${petalos}<circle cx="1088" cy="112" r="11" fill="#ffc93c"/></svg>`);
  return sharp(base).composite([
    { input: ilustracion, left: 30, top: 30 },
    { input: adornos, left: 0, top: 0 },
    { input: numero.data, left: Math.round(118 - numero.info.width / 2), top: Math.round(112 - numero.info.height / 2) },
    { input: nombre.data, left: Math.round((1200 - nombre.info.width) / 2), top: Math.round(1640 - nombre.info.height / 2) }
  ]).png().toBuffer();
}
