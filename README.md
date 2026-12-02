# La Lotería de los Recuerdos · Genesys

Cada asistente elige Hombre o Mujer, su carta, se toma una foto y la IA (Gemini) genera su carta de lotería. La descarga en el celular con un QR.

## Uso
    npm install
    npm start

- App: http://localhost:3000
- Pantalla principal: http://localhost:3000/pantalla
- Galería privada: http://localhost:3000/galeria

## Variables (`.env`)
- `GOOGLE_API_KEY`: clave de Gemini (obligatoria)
- `ADMIN_PASSWORD`: contraseña de la galería (sin ella, la galería queda desactivada)
- `ADMIN_USER`: usuario de la galería (por defecto `admin`)
- `PUBLIC_URL`: dirección pública para el QR
- `GALLERY_DIR`: carpeta persistente para la galería
- `PORT`: puerto (3000)

Para tomar fotos desde el celular hace falta HTTPS (o usar localhost).

## Dónde se guardan las fotos
- `galeria/`: foto original y carta de cada persona
- `downloads/`: cartas para el QR y la pantalla (se conservan las 300 más recientes)

Los nombres y colores de las cartas están en `public/cartas.json`.
