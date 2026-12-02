(function () {
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  // barra de progresso, navbar e parallax
  var nav = $('#nav'), bar = $('#progress'), heroBg = $('#heroBg');
  function onScroll() {
    var y = window.scrollY, h = document.documentElement.scrollHeight - innerHeight;
    bar.style.width = (h > 0 ? (y / h) * 100 : 0) + '%';
    nav.classList.toggle('solid', y > 60);
    if (y < innerHeight && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      heroBg.style.transform = 'translateY(' + y * 0.25 + 'px) scale(1.05)';
    }
  }
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // aparecer ao rolar
  var io = new IntersectionObserver(function (es) {
    es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
  }, { threshold: 0.12 });
  $$('.reveal').forEach(function (el, i) { el.style.transitionDelay = (i % 4) * 80 + 'ms'; io.observe(el); });

  // ciclo do dia
  var imgs = $$('#dayStage img'), slider = $('#daySlider'), label = $('#dayLabel');
  var names = ['Amanhecer', 'Manhã', 'Hora dourada', 'Pôr do sol', 'Noite'];
  var ticks = $$('.day-ticks button');
  function setDay(v) {
    var a = Math.floor(v), f = v - a;
    imgs.forEach(function (im, i) {
      var o = 0;
      if (i === a) o = 1 - f;
      else if (i === a + 1) o = f;
      im.style.opacity = o;
    });
    var n = Math.round(v);
    label.textContent = names[n];
    ticks.forEach(function (t, i) { t.classList.toggle('on', i === n); });
  }
  slider.addEventListener('input', function () { setDay(parseFloat(slider.value)); });
  ticks.forEach(function (t) {
    t.addEventListener('click', function () { slider.value = t.dataset.t; setDay(parseFloat(t.dataset.t)); });
  });
  imgs.forEach(function (im) { im.removeAttribute('loading'); });
  setDay(0);

  // lightbox
  var lb = $('#lightbox'), lbImg = $('#lbImg'), lbCap = $('#lbCap');
  function closeLb() { lb.hidden = true; }
  $$('#gallery .g').forEach(function (b) {
    b.addEventListener('click', function () {
      lbImg.src = b.dataset.src; lbImg.alt = b.dataset.cap; lbCap.textContent = b.dataset.cap; lb.hidden = false;
    });
  });
  lb.addEventListener('click', closeLb);
  addEventListener('keydown', function (e) { if (e.key === 'Escape') closeLb(); });
})();
