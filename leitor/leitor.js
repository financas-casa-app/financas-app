/* Lê a fatura em PDF ou em prints dentro do próprio celular: o arquivo e a senha não saem do aparelho e não são guardados.
   Só é carregado quando a pessoa escolhe um PDF ou prints (o resto do app não depende dele).
   Leitor.pdf(arquivo, {base, senha(errou) → Promise<texto|null>, progresso(txt), parou()}) →
     {texto, n, soma, total, vencimento, pagamentos, imagem} — valores em centavos
   Leitor.prints([imagens], {base, progresso, parou}) → {texto, lidos, repetidos, pretos, soltos}
   Usa pdf.js (Mozilla, Apache 2.0) para o texto e Tesseract (Apache 2.0) quando a página é só imagem. */
var Leitor = (function () {
  var RE_DATA = /^\d{1,2}\/\d{1,2}(?:\/\d{2,4})?$/, MES = '(?:jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)';
  var RE_COMPRA = new RegExp('(?:^|\\s)(\\d{1,2}\\/\\d{1,2}(?:\\/\\d{2,4})?|\\d{1,2}\\s+' + MES + ')\\s+(\\S.*?)\\s+([-−+]?\\s?(?:R\\$)?\\s?[-−]?\\s?\\d{1,3}(?:[.,]?\\d{3})*,\\d{2}\\s?-?)(?=\\s|$)', 'i');
  var RE_PAGTO = /\bDEB\w*\.?\s*AUTOM|\bPAGAMENTO|\bPAGTO|\bPGTO/i;
  var RE_TOTAL = /(saldo desta fatura|total desta fatura|total da fatura|total a pagar|valor da fatura|valor total da fatura)/i;

  function centavos(s) { var neg = /[-−]/.test(s), n = parseInt(s.replace(/\D/g, ''), 10); return neg ? -n : n; }

  /** Palavras {t, x0, x1, y0, y1} → linhas de texto, na ordem de leitura, uma coluna de cada vez. */
  function emLinhas(pal) { return linhasComLugar(pal).map(function (l) { return l.t; }); }
  function linhasComLugar(pal) {
    var ls = [];
    pal.map(function (w) { w.m = (w.y0 + w.y1) / 2; w.a = w.y1 - w.y0; return w; }).sort(function (p, q) { return p.m - q.m; }).forEach(function (w) {
      var u = ls[ls.length - 1];
      if (u && Math.abs(w.m - u.m) < Math.min(u.a, w.a) * 0.5) { u.p.push(w); u.m = u.p.reduce(function (s, x) { return s + x.m; }, 0) / u.p.length; } else ls.push({ m: w.m, a: w.a, p: [w] });
    });
    return ls.map(function (l) {
      l.p.sort(function (p, q) { return p.x0 - q.x0; });
      return { m: l.m, a: l.a, t: l.p.reduce(function (s, w, i) { return s + (i && w.x0 - l.p[i - 1].x1 > w.a * 0.12 ? ' ' : '') + w.t; }, '').replace(/\s+/g, ' ').trim() };
    });
  }
  /** Fatura em duas colunas: há datas de compra dos dois lados da página. Devolve onde cortar (0 = uma coluna). */
  function corteTexto(pal, larg) {
    var xs = pal.filter(function (w) { return /^\d{1,2}\/\d{1,2}(\s|$)/.test(w.t) && w.x0 > larg * 0.48 && pal.some(function (z) { return z !== w && Math.abs(z.y0 - w.y0) < 3 && z.x0 >= w.x1 - 1 && z.x0 - w.x1 < larg * 0.05 && /[A-Za-z]{2}/.test(z.t); }) || (/^\d{1,2}\/\d{1,2}\s+\S*[A-Za-z]{2}/.test(w.t) && w.x0 > larg * 0.48); }).map(function (w) { return w.x0; });
    return xs.length >= 2 ? Math.min.apply(null, xs) - larg * 0.045 : 0;
  }
  function porColuna(pal, corte) {
    if (!corte) return emLinhas(pal);
    return emLinhas(pal.filter(function (w) { return w.x0 < corte; })).concat(emLinhas(pal.filter(function (w) { return w.x0 >= corte; })));
  }
  /** Data de vencimento: ao lado ou logo abaixo da palavra "Vencimento". */
  function vencimento(pal, larg) {
    var r = '';
    pal.some(function (w) {
      if (!/^vencimento/i.test(w.t)) return false;
      var perto = pal.filter(function (z) { return /\d{2}\/\d{2}\/\d{4}/.test(z.t) && z.y0 >= w.y0 - 4 && z.y0 - w.y1 < larg * 0.06 && Math.abs((z.x0 + z.x1) / 2 - (w.x0 + w.x1) / 2) < larg * 0.16; })[0];
      if (perto) r = perto.t.match(/\d{2}\/\d{2}\/\d{4}/)[0]; return !!r;
    });
    return r;
  }
  /** Linhas → compras. O pagamento da fatura anterior não é compra; o que tem valor zero também não. */
  function compras(linhas) {
    var r = { linhas: [], soma: 0, pagamentos: 0, total: null };
    linhas.forEach(function (s) {
      s = s.replace(/(^|\s)(\d{2}\/\d{2})(?=[A-Za-zÀ-ú])/g, '$1$2 ');   // data grudada no nome
      var m = s.match(RE_COMPRA);
      if (m && /[A-Za-zÀ-ú]{2}/.test(m[2].replace(/R\$/g, ''))) {
        var v = centavos(m[3]); if (!v) return;
        if (v < 0 && RE_PAGTO.test(m[2])) { r.pagamentos += -v; return; }
        r.linhas.push(m[1] + ' ' + m[2].trim() + ' ' + (v < 0 ? '-' : '') + (Math.abs(v) / 100).toFixed(2).replace('.', ',')); r.soma += v; return;
      }
      var t = s.match(RE_TOTAL), val = t && s.slice(t.index).match(/\d{1,3}(?:[.,]?\d{3})*,\d{2}/);
      if (val && (r.total === null || /saldo desta fatura/i.test(t[1]))) r.total = centavos(val[0]);
    });
    return r;
  }

  /** Faixa branca de cima a baixo no meio da página = duas colunas. */
  function corteImagem(d, l, a) {
    var ini = Math.floor(l * 0.4), fim = Math.floor(l * 0.6), melhor = [0, 0], de = -1;
    for (var x = ini; x <= fim; x++) {
      var escuro = 0; for (var y = 0; y < a; y += 4) if (d[(y * l + x) * 4] < 200) escuro++;
      if (x < fim && escuro < a / 4 * 0.03) { if (de < 0) de = x; } else if (de >= 0) { if (x - de > melhor[1] - melhor[0]) melhor = [de, x]; de = -1; }
    }
    return melhor[1] - melhor[0] > l * 0.012 ? Math.round((melhor[0] + melhor[1]) / 2) : 0;
  }
  function carregar(src) { return new Promise(function (ok, no) { var s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = function () { no(new Error('Não consegui baixar o leitor. Confira a internet e tente de novo.')); }; document.head.appendChild(s); }); }

  async function abrirOcr(base) {
    if (!window.Tesseract) await carregar(base + 'tesseract.min.js');
    var w; try { w = await Tesseract.createWorker('por', 1, { workerPath: base + 'worker.min.js', corePath: base + 'core', langPath: base + 'lang', workerBlobURL: false, cacheMethod: 'none' }); }
    catch (e) { throw new Error('Não consegui baixar o leitor. Confira a internet e tente de novo.'); }
    await w.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1', user_defined_dpi: '300' });
    return w;
  }

  /** Mesmo texto, aceitando poucas letras trocadas. Números têm de ser iguais. */
  function parecido(a, b) {
    a = a.replace(/\s/g, ''); b = b.replace(/\s/g, ''); if (a === b) return true;
    if (a.replace(/\D/g, '') !== b.replace(/\D/g, '')) return false;
    var p = [], i, j; for (j = 0; j <= b.length; j++) p[j] = j;
    for (i = 1; i <= a.length; i++) { var d = p[0]; p[0] = i; for (j = 1; j <= b.length; j++) { var q = p[j]; p[j] = Math.min(p[j] + 1, p[j - 1] + 1, d + (a[i - 1] === b[j - 1] ? 0 : 1)); d = q; } }
    return p[b.length] <= Math.max(a.length, b.length) * 0.2;
  }
  /** Quanto b está abaixo de a na mesma lista, pelo texto que aparece nos dois. null = não há pedaço em comum. */
  function encaixe(a, b) {
    var votos = {};
    a.forEach(function (x) { b.forEach(function (y) { if (x.t.length > 3 && parecido(x.t, y.t)) { var k = Math.round((x.m - y.m) / 12); votos[k] = (votos[k] || 0) + 1; } }); });
    var melhor = null, n = 1, conta = function (k) { return (votos[k] || 0) + (votos[k - 1] || 0) + (votos[k + 1] || 0); };
    Object.keys(votos).forEach(function (k) { k = +k; var c = conta(k); if (c > n || (c === n && melhor !== null && (votos[k] > votos[melhor] || (votos[k] === votos[melhor] && k < melhor)))) { n = c; melhor = k; } });
    return melhor === null ? null : { dy: melhor * 12, n: n };
  }
  async function prints(arqs, o) {
    var prog = o.progresso || function () {}, ve = function () { if (o.parou && o.parou()) throw new Error('cancelado'); }, ocr = null, tel = [], r = { texto: '', lidos: 0, repetidos: 0, pretos: 0, soltos: 0 };
    arqs = Array.prototype.slice.call(arqs).sort(function (a, b) { return a.name.localeCompare(b.name, undefined, { numeric: true }); });   // o nome do print traz a data e a hora
    try {
      prog('Preparando a leitura…');
      for (var i = 0; i < arqs.length; i++) {
        ve(); var bm; try { bm = await createImageBitmap(arqs[i]); } catch (e) { throw new Error('Não consegui abrir esta imagem.'); }
        var f = 1440 / bm.width, cv = document.createElement('canvas'); cv.width = 1440; cv.height = Math.round(bm.height * f);
        var x = cv.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.fillStyle = '#fff'; x.fillRect(0, 0, cv.width, cv.height); x.drawImage(bm, 0, 0, cv.width, cv.height); bm.close();
        var im = x.getImageData(0, 0, cv.width, cv.height), d = im.data, soma = 0, mn = 255, mx = 0, de = Math.floor(cv.height * 0.08) * cv.width, ate = Math.floor(cv.height * 0.92) * cv.width;
        for (var p = 0; p < d.length; p += 4) { var g = (d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29) >> 8; d[p] = d[p + 1] = d[p + 2] = g; soma += g; if (p / 4 > de && p / 4 < ate) { if (g < mn) mn = g; if (g > mx) mx = g; } }
        if (mx - mn < 40) { r.pretos++; continue; }                                   // o banco bloqueia o print: sai tudo preto
        if (soma / (d.length / 4) < 110) for (p = 0; p < d.length; p += 4) d[p] = d[p + 1] = d[p + 2] = 255 - d[p];   // tema escuro
        x.putImageData(im, 0, 0);
        if (!ocr) ocr = await abrirOcr(o.base);
        ve(); prog(arqs.length > 1 ? 'Lendo o print ' + (i + 1) + ' de ' + arqs.length + '…' : 'Lendo o print…');
        var z = await ocr.recognize(cv, {}, { blocks: true, text: false }), w = [];
        (z.data.blocks || []).forEach(function (b) { b.paragraphs.forEach(function (q) { q.lines.forEach(function (l) { l.words.forEach(function (k) {
          if (k.text.trim()) w.push({ t: k.text.trim(), x0: k.bbox.x0, x1: k.bbox.x1, y0: k.bbox.y0, y1: k.bbox.y1 }); }); }); }); });
        var H = cv.height; tel.push(linhasComLugar(w).map(function (l) { l.b = Math.min(l.m, H - l.m); l.p = l.m / H; return l; })); cv.width = 0;
      }
    } finally { if (ocr) ocr.terminate(); }
    // o mesmo print escolhido duas vezes
    tel = tel.filter(function (b, i) {
      var rep = tel.slice(0, i).some(function (a) { return b.length && b.filter(function (y) { return a.some(function (x) { return Math.abs(x.m - y.m) < 15 && parecido(x.t, y.t); }); }).length >= b.length * 0.8; });
      if (rep) r.repetidos++; return !rep;
    });
    r.lidos = tel.length;
    // topo e rodapé do aplicativo do banco: iguais e no mesmo lugar em outro print
    var limpas = tel.map(function (b, i) {
      var fixas = b.filter(function (y) { return tel.some(function (a, j) { return j !== i && a.some(function (x) { return Math.abs(x.m - y.m) < 8 && parecido(x.t, y.t); }); }); });
      var topo = Math.max.apply(null, fixas.filter(function (y) { return y.p < 0.2; }).map(function (y) { return y.m; }).concat(-1)), base = Math.min.apply(null, fixas.filter(function (y) { return y.p > 0.85; }).map(function (y) { return y.m; }).concat(1e9));
      return b.filter(function (y) { return y.m > topo && y.m < base; });   // o relógio muda de um print para o outro, mas está dentro do topo
    });
    // junta na ordem da lista, sem repetir o pedaço que aparece em dois prints
    var blocos = [];
    limpas.forEach(function (b) {
      var melhor = null;
      blocos.forEach(function (bl) { var e = encaixe(bl, b); if (e && (!melhor || e.n > melhor.e.n)) melhor = { bl: bl, e: e }; });
      if (!melhor) { blocos.push(b.slice()); return; }
      b.forEach(function (y) { var m = y.m + melhor.e.dy; var nova = { m: m, a: y.a, t: y.t, b: y.b };
        var ja = melhor.bl.filter(function (x) { return Math.abs(x.m - m) < Math.max(x.a, y.a) * 0.7; })[0];
        if (!ja) melhor.bl.push(nova); else if (!parecido(ja.t, y.t) && y.b > ja.b) melhor.bl[melhor.bl.indexOf(ja)] = nova;   // lugar disputado: vale a mais longe da borda do print
      });
      melhor.bl.sort(function (p, q) { return p.m - q.m; });
    });
    r.soltos = Math.max(0, blocos.length - 1);
    r.texto = blocos.map(function (bl) { return bl.map(function (l) { return l.t; }).join('\n'); }).join('\n');
    return r;
  }

  async function lerImagem(ocr, cv) {
    var x = cv.getContext('2d', { willReadFrequently: true }), im = x.getImageData(0, 0, cv.width, cv.height), d = im.data;
    for (var i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
    x.putImageData(im, 0, 0);
    var corte = corteImagem(d, cv.width, cv.height), partes = corte ? [[0, corte], [corte, cv.width]] : [[0, cv.width]], lados = [], pal = [];
    for (var k = 0; k < partes.length; k++) {
      var p = document.createElement('canvas'); p.width = partes[k][1] - partes[k][0]; p.height = cv.height; p.getContext('2d').drawImage(cv, -partes[k][0], 0);
      var r = await ocr.recognize(p, {}, { blocks: true, text: false }), w = [];
      (r.data.blocks || []).forEach(function (b) { b.paragraphs.forEach(function (g) { g.lines.forEach(function (l) { l.words.forEach(function (z) {
        if (z.text.trim()) w.push({ t: z.text.trim(), x0: z.bbox.x0, x1: z.bbox.x1, y0: z.bbox.y0, y1: z.bbox.y1 }); }); }); }); });
      lados.push(emLinhas(w)); pal = pal.concat(w.map(function (z) { z.x0 += partes[k][0]; z.x1 += partes[k][0]; return z; }));
      p.width = 0;
    }
    // só são duas colunas se houver compras inteiras do lado direito; senão, o branco era entre o nome e o valor
    var duas = lados.length === 2 && lados[1].filter(function (s) { return RE_COMPRA.test(s.replace(/^(\D*\d{2}\/\d{2})(?=[A-Za-zÀ-ú])/, '$1 ')); }).length >= 2;
    return { linhas: duas ? lados[0].concat(lados[1]) : emLinhas(pal), venc: vencimento(pal, cv.width) };
  }

  async function pdf(arq, o) {
    var prog = o.progresso || function () {}, ve = function () { if (o.parou && o.parou()) throw new Error('cancelado'); };
    prog('Abrindo o PDF…');
    var lib; try { lib = await import(o.base + 'pdf.min.mjs'); } catch (e) { throw new Error('Não consegui baixar o leitor. Confira a internet e tente de novo.'); }
    lib.GlobalWorkerOptions.workerSrc = o.base + 'pdf.worker.min.mjs';
    var bruto = new Uint8Array(await arq.arrayBuffer()), senha, tarefa, doc = null, ocr = null;
    try {
      while (!doc) {
        ve(); tarefa = lib.getDocument({ data: bruto.slice(), password: senha, wasmUrl: o.base + 'wasm/', enableXfa: false });
        try { doc = await tarefa.promise; } catch (e) {
          await tarefa.destroy();
          if (e.name !== 'PasswordException') throw new Error('Não consegui abrir este PDF.');
          senha = await o.senha(e.code === lib.PasswordResponses.INCORRECT_PASSWORD);
          if (senha === null || senha === undefined) throw new Error('cancelado');
        }
      }
      senha = '';
      var linhas = [], venc = '';
      for (var n = 1; n <= doc.numPages; n++) {
        ve(); prog('Lendo a página ' + n + ' de ' + doc.numPages + '…');
        var pg = await doc.getPage(n), vp = pg.getViewport({ scale: 1 }), pal = [];
        (await pg.getTextContent()).items.forEach(function (i) {
          if (!i.str || !i.str.trim()) return;
          var t = lib.Util.transform(vp.transform, i.transform), a = Math.hypot(t[2], t[3]) || 8;
          pal.push({ t: i.str.trim(), x0: t[4], x1: t[4] + i.width, y0: t[5] - a, y1: t[5] });
        });
        linhas = linhas.concat(porColuna(pal, corteTexto(pal, vp.width))); venc = venc || vencimento(pal, vp.width);
      }
      var r = compras(linhas); r.imagem = false;
      if (!r.linhas.length) {   // PDF que é só imagem (impresso ou escaneado)
        linhas = []; prog('Preparando a leitura…');
        ocr = await abrirOcr(o.base);
        for (n = 1; n <= doc.numPages; n++) {
          ve(); prog('Lendo a página ' + n + ' de ' + doc.numPages + '…');
          pg = await doc.getPage(n); vp = pg.getViewport({ scale: 1 }); vp = pg.getViewport({ scale: 2480 / vp.width });
          var cv = document.createElement('canvas'); cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
          await pg.render({ canvas: cv, viewport: vp, background: '#fff' }).promise;
          var li = await lerImagem(ocr, cv); linhas = linhas.concat(li.linhas); venc = venc || li.venc; cv.width = 0; pg.cleanup();
        }
        r = compras(linhas); r.imagem = true;
      }
      return { texto: r.linhas.join('\n'), n: r.linhas.length, soma: r.soma, total: r.total, vencimento: venc, pagamentos: r.pagamentos, imagem: r.imagem };
    } finally { if (ocr) ocr.terminate(); if (tarefa) tarefa.destroy(); }
  }
  return { pdf: pdf, prints: prints };
})();
