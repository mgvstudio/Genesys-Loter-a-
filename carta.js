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
  const ilustracion = await sharp(arte).resize(1120, 1493, { fit: 'cover', position: 'top' }).png().toBuffer();
  const nombre = await texto(carta.nombre.toUpperCase(), '#1d1a24', 1000, 100);
  const numero = await texto(String(carta.id).padStart(2, '0'), '#1d1a24', 150, 70);
  const base = Buffer.from(`<svg width="1200" height="1800" xmlns="http://www.w3.org/2000/svg">
    <rect width="1200" height="1800" rx="36" fill="#fff8ec"/>
    <rect x="40" y="1555" width="1120" height="205" rx="12" fill="${PLACAS[carta.color]}"/></svg>`);
  const sello = Buffer.from(`<svg width="${numero.info.width + 48}" height="${numero.info.height + 36}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" rx="16" fill="#fff8ec"/></svg>`);
  return sharp(base).composite([
    { input: ilustracion, left: 40, top: 40 },
    { input: sello, left: 66, top: 66 },
    { input: numero.data, left: 90, top: 84 },
    { input: nombre.data, left: Math.round((1200 - nombre.info.width) / 2), top: Math.round(1657 - nombre.info.height / 2) }
  ]).png().toBuffer();
}
