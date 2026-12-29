/* Rent payment destinations. No account details are bundled with this app.
   Uploaded QR images are decoded locally with jsQR 1.4.0, Apache-2.0.
   Source: https://github.com/cozmo/jsQR/tree/8e6a036beafa7053dd44b1b76ac578d22b1b3311 */
const RentUPI = (() => {
  const apps = [
    ['Any UPI app', '', 'upi://pay?'],
    ['Google Pay', 'com.google.android.apps.nbu.paisa.user', 'gpay://upi/pay?'],
    ['PhonePe', 'com.phonepe.app', 'phonepe://pay?'],
    ['Paytm', 'net.one97.paytm', 'paytmmp://pay?']
  ];
  const validId = id => /^[A-Za-z0-9._-]{2,128}@[A-Za-z][A-Za-z0-9._-]{1,63}$/.test(id);
  const validImage = src => typeof src === 'string' && src.length < 9000000 &&
    /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(src);
  const invalid = 'Use a clear, reusable UPI QR from your payment app.';
  const mismatch = 'The QR and saved UPI ID belong to different recipients. Ask the admin to check Payment Setup.';

  // Older versions shipped a sample QR, sometimes copied into stored settings.
  // Never treat that specific image as the owner’s uploaded payment instructions.
  async function legacyImage(src) {
    if (src.length !== 106922) return false;
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(src));
    return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('') ===
      'bbd27e25f423682168e20f01365e2908102452c17cc743acc52207bca8b0226c';
  }

  function parseStatic(raw) {
    // Validate before using the original query in an href, QR or Android intent.
    if (typeof raw !== 'string' || raw.length > 1024 ||
        !/^upi:\/\/pay\?[!-~]+$/i.test(raw) || /[#;"<>\\]|%(?![a-f\d]{2})/i.test(raw)) {
      throw new Error(invalid);
    }
    const query = raw.slice('upi://pay?'.length);
    const p = new URLSearchParams(query);
    const seen = new Set();
    for (const [name, value] of p) {
      const key = name.toLowerCase();
      if (!/^[a-z][a-z0-9]{0,24}$/.test(key) || seen.has(key) ||
          /[\x00-\x1f\x7f]/.test(value) || ['url','callback','redirect','redirecturl'].includes(key)) {
        throw new Error(invalid);
      }
      seen.add(key);
    }
    const id = p.get('pa') || '';
    if (!validId(id) || !query.split('&').some(s => s.startsWith('pa='))) throw new Error(invalid);
    if (seen.has('tr') || seen.has('tid') || seen.has('mam') ||
        (seen.has('am') && !/^0(?:\.0{1,2})?$/.test(p.get('am'))) ||
        (seen.has('cu') && p.get('cu') !== 'INR')) {
      throw new Error('This QR includes an order or amount. Upload a reusable QR with no fixed amount.');
    }
    return {id, query, manual: true};
  }

  async function readImage(src) {
    if (!validImage(src)) throw new Error(invalid);
    const image = new Image();
    image.src = src;
    try {
      await Promise.all([image.decode(), import('./assets/jsQR-1.4.0.js')]);
    } catch {
      throw new Error('Could not open the QR. Check your connection and try again.');
    }
    const scale = Math.min(1, 1500 / Math.max(image.naturalWidth, image.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(image.naturalWidth * scale));
    c.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(image, 0, 0, c.width, c.height);
    const pixels = ctx.getImageData(0, 0, c.width, c.height);
    const found = window.jsQR(pixels.data, c.width, c.height);
    if (!found) throw new Error(invalid);
    return parseStatic(found.data);
  }

  function standee(id) {
    if (validId(id) && /^paytm\.[\w.-]+@pty$/i.test(id)) {
      return {id, query: 'pa=' + id + '&pn=Paytm', manual: true};
    }
    return null;
  }

  async function destination(settings, amount, room) {
    const id = String(settings?.upi || '').trim();
    const src = settings?.pq || '';
    if (id && !validId(id)) throw new Error('Invalid UPI ID. Ask the admin to check Payment Setup.');
    if (src && !(await legacyImage(src))) {
      const qr = await readImage(src);
      if (id && qr.id.toLowerCase() !== id.toLowerCase()) throw new Error(mismatch);
      return qr;
    }
    if (!id) return null;
    // Existing Paytm standees may have been configured by ID alone.
    // Preserve their open amount. Never substitute account/IFSC text for a name.
    const paytm = standee(id);
    if (paytm) return paytm;
    if (!Number.isSafeInteger(amount) || amount < 1) throw new Error('Check the rent amount.');
    const query = 'pa=' + id + '&pn=FAZIYO%20PG&am=' + amount.toFixed(2) +
      '&cu=INR&tn=' + encodeURIComponent('Rent ' + room);
    return {id, query, manual: false};
  }

  function links(query, android) {
    return apps.map(([name, pkg, prefix]) => {
      const href = android && pkg
        ? 'intent://pay?' + query + '#Intent;scheme=upi;package=' + pkg + ';end'
        : prefix + query;
      return {name, href};
    });
  }

  // Prepare a PNG before the click. iOS requires a user gesture for the share sheet.
  async function save(src, share) {
    if (!validImage(src)) throw new Error('Open the payment screen again to save the QR.');
    const filename = 'FAZIYO-rent-QR.png';
    if (share && navigator.share && navigator.canShare && window.File) {
      try {
        const bytes = Uint8Array.from(atob(src.split(',')[1]), c => c.charCodeAt(0));
        const file = new File([bytes], filename, {type: 'image/png'});
        if (navigator.canShare({files: [file]})) {
          await navigator.share({files: [file]});
          return;
        }
      } catch (error) {
        if (error.name === 'AbortError') return;
      }
    }
    const a = document.createElement('a');
    a.href = src;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  return {validId, validImage, legacyImage, parseStatic, readImage, destination, standee, links, save};
})();
