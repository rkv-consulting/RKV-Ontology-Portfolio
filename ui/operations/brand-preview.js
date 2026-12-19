(() => {
 const n = Number(new URLSearchParams(location.search).get('logo'));
 if (!Number.isInteger(n) || !window.rkvLogos[n-1]) return;
 const d = window.rkvLogos[n-1];
 const mark = document.querySelector('.logo');
 const symbol = `<svg aria-hidden="true" viewBox="-4 -4 108 108" fill="currentColor">${d.symbol}</svg>`;
 mark.removeAttribute('role');
 mark.removeAttribute('aria-label');
 mark.innerHTML = `<a class="brandLink" aria-label="Compare RKV logos, previewing ${d.name}" title="Compare RKV logos · ${d.name}" href="brand.html#logo-${n}"><svg aria-hidden="true" fill="currentColor" viewBox="${d.box}">${d.lockup}</svg></a>`;
 document.querySelector('.aistar').innerHTML = symbol;
 const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-12 -12 124 124" fill="white" color="white"><rect x="-12" y="-12" width="124" height="124" rx="17" fill="black"/>${d.symbol}</svg>`;
 document.querySelector('link[rel=icon]').href = 'data:image/svg+xml,' + encodeURIComponent(icon);
})();
