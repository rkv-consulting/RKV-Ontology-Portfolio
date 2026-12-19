// Vector is built into the product. Only explicit gallery previews need the other marks.
(async () => {
 const n = Number(new URLSearchParams(location.search).get('logo'));
 if (!Number.isInteger(n) || n < 1 || n > 15) return;
 try {
  await import('./brand-data.js');
 } catch {
  // Embeds may omit the optional gallery.
  return;
 }
 const d = window.rkvLogos?.[n - 1];
 if (!d) return;
 const mark = document.querySelector('.logo');
 mark.removeAttribute('role');
 mark.removeAttribute('aria-label');
 mark.innerHTML = `<a class="brandLink" aria-label="Compare RKV logos, previewing ${d.name}" title="Compare RKV logos · ${d.name}" href="brand.html#logo-${n}"><svg aria-hidden="true" fill="currentColor" viewBox="${d.box}">${d.lockup}</svg></a>`;
 document.querySelector('#rkv-symbol').innerHTML = d.symbol;
 const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-12 -12 124 124" fill="white" color="white"><rect x="-12" y="-12" width="124" height="124" rx="17" fill="black"/>${d.symbol}</svg>`;
 document.querySelector('link[rel=icon]').href = 'data:image/svg+xml,' + encodeURIComponent(icon);
})();
