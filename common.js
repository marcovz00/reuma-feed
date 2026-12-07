// Funzioni che usano sia l'app (index.html) sia il pannello sviluppatore (admin.html): una sola copia,
// così restano uguali. In particolare authKey: se l'app e il pannello la calcolassero in modo diverso,
// la stessa password non funzionerebbe più in uno dei due.
const RW = (() => {
  // alcuni titoli e autori arrivano con entità HTML (M&#xfc;ller): le decodifica prima di mostrarli
  const dec = (s) => String(s ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&(amp|lt|gt|quot|apos);/g, (_, n) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[n]));
  // testo sicuro dentro l'HTML (anche negli attributi)
  const esc = (s) => dec(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // solo indirizzi https (mai javascript: o simili nei link)
  const https = (u) => (/^https:\/\//i.test(u || '') ? u : '');
  // La password non lascia il dispositivo: se ne ricava una «chiave di accesso» (PBKDF2, 300.000 passaggi).
  // Il sale resta 'RheumWeek|' (nome precedente dell'app): cambiarlo renderebbe inutilizzabili le password esistenti.
  async function authKey(email, password) {
    const te = new TextEncoder();
    const salt = await crypto.subtle.digest('SHA-256', te.encode('RheumWeek|' + email.trim().toLowerCase()));
    const key = await crypto.subtle.importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 300000 }, key, 256);
    return btoa(String.fromCharCode(...new Uint8Array(bits)));
  }
  return Object.freeze({ dec, esc, https, authKey });
})();
