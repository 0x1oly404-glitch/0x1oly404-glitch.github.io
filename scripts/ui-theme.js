/*!
 * ui-theme.js — inject a standalone UI skin without touching the Hexo theme.
 *
 * The theme (hexo-theme-landscape) is used as-is. This filter appends one
 * stylesheet link to every rendered page, chosen by `ui_theme` in _config.yml:
 *
 *     ui_theme: neon    # paper | terminal | blueprint | index
 *                       # | neon | magazine | brutal   (empty = stock look)
 *
 * Each skin is a single self-contained file in source/css/ui/<name>.css.
 * A `?ui=<name>` query string overrides the skin at runtime, which is handy
 * for comparing directions side by side; remove it when you are done.
 *
 * It also tags each code block with its language (`data-lang`) so a skin can
 * print a caption above it, and loads source/js/ui.js (scroll progress,
 * article outline, list reveal) that the newer skins style.
 */
'use strict';

const SKINS = [
  'paper', 'terminal', 'blueprint', 'index',
  'neon', 'magazine', 'brutal'
];

const STYLESHEET =
  '<script>(function(){var m=location.search.match(/[?&]ui=([a-z]+)/),l=document.getElementById("ui-theme");' +
  'if(m&&l)l.href=l.href.replace(/[^/]+\\.css$/,m[1]+".css")})();</script>';

const LANG_TAG =
  '<script>addEventListener("DOMContentLoaded",function(){' +
  'document.querySelectorAll("figure.highlight").forEach(function(f){' +
  'var m=/(?:^|\\s)highlight\\s+([A-Za-z0-9+#._-]+)/.exec(f.className);' +
  'if(m&&!f.hasAttribute("data-lang"))f.setAttribute("data-lang",m[1])})});</script>';

hexo.extend.filter.register('after_render:html', function (str) {
  if (!str || str.indexOf('</head>') === -1) return str;

  const root = hexo.config.root || '/';
  const base = root.endsWith('/') ? root : root + '/';
  const skin = String(hexo.config.ui_theme || '').trim();
  if (!SKINS.includes(skin)) return str;

  const tags = [
    '<link rel="stylesheet" href="' + base + 'css/ui/' + skin + '.css" id="ui-theme">',
    STYLESHEET,
    LANG_TAG,
    '<script src="' + base + 'js/ui.js" defer></script>'
  ].join('\n  ');

  return str.replace('</head>', '  ' + tags + '\n</head>');
});
