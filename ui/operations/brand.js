(() => {
  const logos = window.rkvLogos;
  const grid = document.getElementById('grid');
  const params = new URLSearchParams(location.search);
  let format = ['symbol','size'].includes(params.get('format')) ? params.get('format') : 'logo';
  let tone = params.get('tone') === 'dark' ? 'dark' : 'light';
  function render() {
    const url = new URL(location.href);
    document.documentElement.dataset.tone = tone;
    for (const [group, value] of Object.entries({tone,format})) {
      url.searchParams.set(group,value);
      for (const button of document.querySelectorAll('[data-'+group+']')) {
        button.setAttribute('aria-pressed', String(button.dataset[group] === value));
      }
    }
    history.replaceState(null,'',url);
    grid.innerHTML = logos.map((d,i) => {
      const n = String(i+1).padStart(2,'0');
      const symbol = format !== 'logo';
      const inner = symbol ? d.symbol : d.lockup;
      const viewBox = symbol ? '-4 -4 108 108' : d.box;
      const color = tone === 'dark' ? 'white' : 'black';
      const file = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" color="${color}" fill="${color}" aria-label="RKV ${d.name}">${inner}</svg>`;
      const art = format === 'size' ? [16,24,32,48,64].map(size => `<div class="scale"><svg aria-hidden="true" width="${size}" height="${size}" fill="currentColor" viewBox="${viewBox}">${inner}</svg>${size}</div>`).join('') :
        `<svg class="${symbol?'symbol':'full'}" aria-hidden="true" viewBox="${viewBox}" fill="currentColor">${inner}</svg>`;
      return `<article id="logo-${i+1}">
        <div class="meta"><span class="num">${n}</span>${d.name}<span class="font">${d.font}</span></div>
        <div role="img" aria-label="RKV ${d.name} ${format==='size'?'symbol at 16 to 64 pixels':format}" class="display">${art}</div>
        <footer><a href="./?business=manufacturing&amp;size=12&amp;logo=${i+1}" aria-label="Try ${d.name} in dashboard">Try in dashboard <span>↗</span></a>
        <a download="RKV-${n}-${symbol?'symbol':'logo'}-${color}.svg" href="data:image/svg+xml;charset=utf-8,${encodeURIComponent(file)}" aria-label="Download ${d.name} ${color} ${symbol?'symbol':'logo'} SVG">SVG <span>↓</span></a></footer></article>`;
    }).join('');
  }
  document.querySelector('.toolbar').addEventListener('click', e => {
    const b=e.target.closest('button');
    if(!b) return;
    if(b.dataset.tone)tone=b.dataset.tone;
    if(b.dataset.format)format=b.dataset.format;
    render();
  });
  render();
})();
