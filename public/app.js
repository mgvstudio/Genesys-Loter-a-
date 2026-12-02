const $ = id => document.getElementById(id);
let cameraStream = null, cartas = [], carta = null, photo = '', modelo = 'clasico';
const fondo = c => `img/fondos/${modelo === 'clasico' ? c.color : modelo}.jpg`;

function show(id) {
    document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === id));
    window.scrollTo(0, 0);
}
function showToast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 3500);
}

// Paso 1: términos y género
const generos = document.querySelectorAll('.genero');
$('termsCheckbox').addEventListener('change', e => generos.forEach(b => { b.disabled = !e.target.checked; }));
$('openTerms').addEventListener('click', e => { e.preventDefault(); $('termsModal').classList.add('open'); });
$('closeTerms').addEventListener('click', () => $('termsModal').classList.remove('open'));
fetch('cartas.json').then(r => r.json()).then(d => { cartas = d; });

// Paso 2: carta
function pintarCartas(genero) {
    carta = null;
    $('cardNext').disabled = true;
    $('cartas').replaceChildren(...cartas.filter(c => c.genero === genero).map(c => {
        const b = document.createElement('button');
        b.className = 'carta';
        b.innerHTML = `<span style="background-image:url(${fondo(c)})" data-num="${String(c.id).padStart(2, '0')}"></span>${c.nombre}`;
        b.dataset.id = c.id;
        b.addEventListener('click', () => {
            document.querySelectorAll('.carta').forEach(x => x.classList.toggle('selected', x === b));
            carta = c;
            $('cardNext').disabled = false;
        });
        return b;
    }));
    show('s-card');
}
// Modelo de tarjeta: cambia el fondo de las vistas previas sin perder la carta elegida
const botonesModelo = document.querySelectorAll('[data-modelo]');
function elegirModelo(m) {
    modelo = m;
    botonesModelo.forEach(b => b.classList.toggle('ghost', b.dataset.modelo !== m));
    document.querySelectorAll('.carta').forEach(b => {
        b.querySelector('span').style.backgroundImage = `url(${fondo(cartas.find(c => c.id === Number(b.dataset.id)))})`;
    });
}
botonesModelo.forEach(b => b.addEventListener('click', () => elegirModelo(b.dataset.modelo)));
generos.forEach(b => b.addEventListener('click', () => pintarCartas(b.dataset.genero)));
$('backGender').addEventListener('click', () => show('s-gender'));
$('cardNext').addEventListener('click', () => { $('photoTitle').textContent = carta.nombre; show('s-photo'); });
$('backCard').addEventListener('click', () => show('s-card'));

// Paso 3: foto con vista previa
function setPreview(src) {
    photo = src;
    $('imagePreview').src = src;
    $('imagePreview').hidden = !src;
    $('generateBtn').disabled = !src;
    $('cameraBtn').textContent = src ? 'Tomar otra' : 'Tomar foto';
}
$('cameraBtn').addEventListener('click', async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showToast('Tu navegador no permite acceso a la cámara (usa HTTPS o localhost).');
        return;
    }
    try {
        // Resolución decente y cámara frontal; el navegador ajusta a la orientación del dispositivo
        cameraStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } },
            audio: false
        });
        const v = $('cameraVideo');
        v.srcObject = cameraStream;
        v.setAttribute('playsinline', '');
        v.muted = true;
        $('cameraModal').classList.add('open');
        try { await v.play(); } catch (e) { /* autoplay ya lo inicia */ }
    } catch (err) {
        let msg = 'No se pudo acceder a la cámara.';
        if (err.name === 'NotFoundError') msg = 'No se detectó ninguna cámara.';
        else if (err.name === 'NotAllowedError') msg = 'Permiso de cámara denegado.';
        else if (err.name === 'NotReadableError') msg = 'La cámara está siendo usada por otra aplicación.';
        showToast(msg);
    }
});

function closeCamera() {
    $('cameraModal').classList.remove('open');
    if (cameraStream) { cameraStream.getTracks().forEach(t => t.stop()); cameraStream = null; }
}
$('closeCameraBtn').addEventListener('click', closeCamera);

$('captureBtn').addEventListener('click', () => {
    let count = 3;
    const el = $('countdown');
    $('captureBtn').disabled = true;
    el.style.display = 'flex';
    el.textContent = count;
    const timer = setInterval(() => {
        count--;
        if (count > 0) { el.textContent = count; return; }
        clearInterval(timer);
        el.style.display = 'none';
        $('captureBtn').disabled = false;
        const v = $('cameraVideo');
        const c = document.createElement('canvas');
        c.width = v.videoWidth; c.height = v.videoHeight;
        const ctx = c.getContext('2d');
        ctx.translate(c.width, 0); ctx.scale(-1, 1); // quitar efecto espejo del preview
        ctx.drawImage(v, 0, 0);
        setPreview(c.toDataURL('image/jpeg', 0.92));
        closeCamera();
    }, 1000);
});

function dataURLtoFile(dataurl, filename) {
    const arr = dataurl.split(',');
    const mime = arr[0].match(/:(.*?);/)[1];
    const bstr = atob(arr[1]);
    const u8 = new Uint8Array(bstr.length);
    for (let i = 0; i < bstr.length; i++) u8[i] = bstr.charCodeAt(i);
    return new File([u8], filename, { type: mime });
}

// Generar
$('generateBtn').addEventListener('click', async () => {
    $('loading').style.display = 'flex';
    try {
        const fd = new FormData();
        fd.append('image', await (await fetch(photo)).blob(), 'foto.jpg');
        fd.append('carta', carta.id);
        fd.append('modelo', modelo);
        const res = await fetch('/api/generate', { method: 'POST', body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Error al generar la carta');
        $('resultImage').src = data.image;
        $('qrImage').src = data.qrCode;
        $('downloadBtn').href = data.image;
        $('downloadBtn').download = `Loteria_${Date.now()}.png`;
        show('s-result');
    } catch (e) {
        showToast(e.message || 'Error al generar la carta');
    } finally {
        $('loading').style.display = 'none';
    }
});

$('newBtn').addEventListener('click', () => {
    setPreview('');
    elegirModelo('clasico');
    $('termsCheckbox').checked = false;
    generos.forEach(b => { b.disabled = true; });
    show('s-gender');
});

// Aviso si falta la API key
fetch('/api/health').then(r => r.json()).then(d => {
    if (!d.hasApiKey) showToast('Configura GOOGLE_API_KEY en el archivo .env');
}).catch(() => {});
