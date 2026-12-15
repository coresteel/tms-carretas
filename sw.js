/* Plataforma KE — funcionamento offline das telas.
   Os dados vêm sempre do Supabase (precisa de internet); aqui guardamos só
   os arquivos do app para abrir rápido e mesmo com sinal fraco.
   Ao publicar uma versão nova, aumente o número da VERSAO. */
const VERSAO = 'plataforma-v47';
const ARQUIVOS = [
  './', './index.html', './config.js', './manifest.webmanifest',
  './core/plataforma.js', './core/premium.css', './core/inicio.js', './core/inicio.css', './vendor/supabase.js',
  './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png',
  './modulos/carreta/index.html', './modulos/carreta/app.js', './modulos/carreta/cte-leitor.js', './modulos/carreta/styles.css',
  './modulos/carreta/cte.css', './modulos/carreta/motorista.css',
  './modulos/orcamentos/index.html', './aprovar/index.html', './vendor/qrcode.js', './vendor/pdfjs/pdf.min.js', './vendor/pdfjs/pdf.worker.min.js',
  './modulos/cotacoes/index.html', './modulos/cotacoes/cotacoes.js', './modulos/cotacoes/cotacoes.css', './cotar/index.html', './pix/index.html',
  './modulos/romaneios/index.html', './modulos/romaneios/romaneios.js', './modulos/romaneios/romaneios.css', './vendor/jspdf.umd.min.js',
  './modulos/loja/index.html', './modulos/loja/loja.js', './modulos/loja/loja.css',
  './modulos/pdv/index.html', './modulos/pdv/pdv.js', './modulos/pdv/pdv.css'
];
self.addEventListener('install', e => e.waitUntil(
  caches.open(VERSAO).then(c => Promise.all(ARQUIVOS.map(a => c.add(a).catch(() => null)))).then(() => self.skipWaiting())
));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSAO).map(k => caches.delete(k)))).then(() => self.clients.claim())
));
/* Rede primeiro (sempre a versão mais nova); sem internet, usa a cópia guardada.
   Com sinal fraco, depois de 4 s abre a cópia guardada e a rede termina em segundo
   plano, atualizando a cópia para a próxima vez.
   A cópia é guardada SEM o "?…" do endereço: links como aprovar/?t=… ou
   achados.json?t=123 não enchem o aparelho com uma cópia por abertura. */
const ESPERA_REDE = 4000;
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const chave = url.origin + url.pathname;
  const doCache = () => caches.match(chave).then(r => r || caches.match(e.request, { ignoreSearch: true }));
  const rede = fetch(e.request).then(r => {
    if (r.ok && r.type === 'basic') { const c = r.clone(); caches.open(VERSAO).then(cache => cache.put(chave, c)); }
    return r;
  });
  const lento = new Promise(ok => setTimeout(ok, ESPERA_REDE)).then(doCache).then(r => r || rede);
  e.respondWith(Promise.race([rede, lento]).catch(() => doCache().then(r => r || rede)));
});
