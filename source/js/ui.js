/*!
 * ui.js — progressive decoration for the "designed" skins.
 *
 * Adds, without touching the theme templates:
 *   1. a scroll-progress line at the top of the page
 *   2. an auto outline (h2/h3) pinned to the right edge on article pages
 *   3. a one-shot reveal for list rows
 *
 * Every node carries a class that the skins style; a skin that does not know
 * a node simply leaves it invisible, so older skins are unaffected.
 */
(function () {
  'use strict';

  var doc = document;
  var root = doc.documentElement;
  root.classList.add('has-ui-js');

  /* ---------------------------------------------------------------- progress */
  var bar = doc.createElement('div');
  bar.className = 'ui-progress';
  bar.setAttribute('aria-hidden', 'true');
  doc.body.appendChild(bar);

  var ticking = false;
  function onScroll() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(function () {
      var h = doc.documentElement;
      var max = h.scrollHeight - h.clientHeight;
      var p = max > 0 ? Math.min(1, Math.max(0, h.scrollTop / max)) : 0;
      bar.style.transform = 'scaleX(' + p + ')';
      ticking = false;
    });
  }
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  /* ------------------------------------------------------------------ outline */
  var entry = doc.querySelector('.article-entry');
  var heads = entry ? entry.querySelectorAll('h2, h3') : [];
  if (entry && heads.length >= 3 && doc.querySelector('#article-nav')) {
    var nav = doc.createElement('nav');
    nav.className = 'ui-outline';
    nav.setAttribute('aria-label', '文章目录');

    var title = doc.createElement('div');
    title.className = 'ui-outline-title';
    title.textContent = 'OUTLINE';
    nav.appendChild(title);

    var list = doc.createElement('ol');
    list.className = 'ui-outline-list';
    var items = [];

    Array.prototype.forEach.call(heads, function (h, i) {
      if (!h.id) h.id = 'sec-' + (i + 1);
      var li = doc.createElement('li');
      li.className = 'ui-outline-item ui-outline-' + h.tagName.toLowerCase();
      var a = doc.createElement('a');
      a.href = '#' + h.id;
      a.textContent = h.textContent.replace(/^[#\s]+/, '').slice(0, 26);
      li.appendChild(a);
      list.appendChild(li);
      items.push({ h: h, a: a, li: li });
    });

    nav.appendChild(list);
    doc.body.appendChild(nav);

    var current = null;
    function setActive(rec) {
      if (current === rec) return;
      if (current) current.li.classList.remove('is-active');
      current = rec;
      if (current) current.li.classList.add('is-active');
    }

    /* scroll-driven, so jumping into the middle of a long post still lights
       the right entry (an IntersectionObserver only fires on crossings) */
    var olTick = false;
    function syncOutline() {
      if (olTick) return;
      olTick = true;
      requestAnimationFrame(function () {
        var active = null;
        for (var i = 0; i < items.length; i++) {
          if (items[i].h.getBoundingClientRect().top <= 140) active = items[i];
          else break;
        }
        setActive(active);
        olTick = false;
      });
    }
    addEventListener('scroll', syncOutline, { passive: true });
    addEventListener('resize', syncOutline, { passive: true });
    syncOutline();
  }

  /* ------------------------------------------------------------------- reveal */
  if ('IntersectionObserver' in window) {
    var rows = doc.querySelectorAll('#main > .article, .archives-wrap');
    if (rows.length) {
      var ro = new IntersectionObserver(function (records) {
        records.forEach(function (r) {
          if (r.isIntersecting) {
            r.target.classList.add('is-in');
            ro.unobserve(r.target);
          }
        });
      }, { rootMargin: '0px 0px -8% 0px' });
      Array.prototype.forEach.call(rows, function (el, i) {
        el.classList.add('ui-reveal');
        el.style.setProperty('--ui-delay', (i % 4) * 60 + 'ms');
        ro.observe(el);
      });
    }
  }
})();
