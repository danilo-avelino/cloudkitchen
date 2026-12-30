// Peças comuns de mesa.html e cardapio.html (cliente) e garcom.html (garçom). Fala só com a edge function `pdv`.
(function () {
  var BASE = "https://dnvrerivultswuirxnns.supabase.co";

  // Monta elementos com textContent: nada vindo do servidor vira HTML.
  function h(tag, props) {
    var n = document.createElement(tag);
    if (tag === "img") n.loading = "lazy"; // antes do src: no iPhone, depois dele já baixou todas as fotos do cardápio de uma vez
    Object.keys(props || {}).forEach(function (k) {
      if (k === "class") n.className = props[k];
      else if (k.slice(0, 2) === "on") n[k] = props[k];
      else if (props[k] === true) n.setAttribute(k, "");
      else if (props[k] !== false && props[k] != null) n.setAttribute(k, props[k]);
    });
    Array.prototype.slice.call(arguments, 2).flat().forEach(function (c) { if (c != null && c !== false) n.append(c); });
    return n;
  }

  function call(action, data) {
    // Roda ao lado do banco (Oregon): do Brasil, cada ida da função até ele custa ~0,2 s.
    return fetch(BASE + "/functions/v1/pdv?forceFunctionRegion=us-west-2", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.assign({}, data, { action: action })) })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (r.ok) return j;
          var e = new Error(j.error || "Não deu certo. Tente de novo."); e.status = r.status; throw e;
        });
      }, function () { throw new Error("Sem conexão. Confira a internet e tente de novo."); });
  }

  var ICONS = { bell: "M6 16V11a6 6 0 0 1 12 0V16L19.5 18H4.5ZM10 21H14", bill: "M6 3H18V21L15 19L12 21L9 19L6 21ZM9 8H15M9 12H15", check: "M5 12L10 17L19 7", plus: "M12 5V19M5 12H19", minus: "M5 12H19", x: "M6 6L18 18M18 6L6 18", back: "M15 5L8 12L15 19", clock: "M12 7V12L15 14M12 3a9 9 0 1 0 .01 0", out: "M10 4H4V20H10M15 8L19 12L15 16M19 12H9", del: "M9 6H21V18H9L3 12ZM12.5 9.5L17 14.5M17 9.5L12.5 14.5", move: "M4 8H18L14 4M20 16H6L10 20" };
  function icon(name, size) {
    var NS = "http://www.w3.org/2000/svg", s = document.createElementNS(NS, "svg"), p = document.createElementNS(NS, "path");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("width", size || 18); s.setAttribute("height", size || 18); s.setAttribute("aria-hidden", "true");
    p.setAttribute("d", ICONS[name]); s.append(p);
    return s;
  }
  function photo(path) { return BASE + "/storage/v1/object/public/pdv-menu/" + path; }
  // Texto preto ou branco sobre a cor da marca (mesma conta de lib-pdv.js).
  function ink(hex) {
    var c = [1, 3, 5].map(function (k) { var v = parseInt(hex.slice(k, k + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] > 0.18 ? "#1d1d1b" : "#ffffff";
  }

  // Marca escolhida em PDV > Configurar: cor dos botões, detalhe e logo (letreiros prontos em marcas/<slug>.svg).
  var LOGOS = ["nippon"];
  function paint(b) {
    var set = function (k, v) { document.body.style.setProperty(k, v); }, hex = /^#[0-9a-f]{6}$/i;
    if (b && hex.test(b.color || "")) { set("--accent", b.color); set("--accent-fg", ink(b.color)); }
    if (b && hex.test(b.accent || "")) { set("--mark", b.accent); set("--mark-fg", ink(b.accent)); }
  }
  function brandMark(b, title) {
    var src = b && b.logo ? photo(b.logo) : b && LOGOS.indexOf(b.slug) >= 0 ? "marcas/" + b.slug + ".svg" : null;
    return h("h1", {}, src ? h("img", { src: src, alt: title }) : title);
  }

  function brl(v) { return (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }); }
  function time(iso) { return new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }); }
  // Nomes iguais sem diferenciar maiúsculas, acentos e espaços. Mesma regra de pdvGuestKey (lib-pdv.js).
  function sameName(s) { return String(s || "").normalize("NFD").replace(/[\u0300-\u036f\s]/g, "").toLowerCase(); }

  function toast(text) {
    document.querySelectorAll(".toast").forEach(function (t) { t.remove(); });
    var t = h("div", { class: "toast", role: "status" }, text);
    (document.querySelector("dialog[open]") || document.body).append(t);
    setTimeout(function () { t.remove(); }, 4000);
  }

  // Botão com trava de duplo toque e "Carregando…". fn devolve uma promise; o erro vira aviso.
  function button(label, cls, fn, ico) {
    var inside = ico ? [icon(ico), label] : [label], b = h("button", { type: "button", class: cls || "" }, inside);
    b.onclick = function () {
      if (b.disabled) return;
      b.disabled = true; b.textContent = "Carregando…";
      Promise.resolve().then(fn).catch(function (e) { toast(e.message); }).then(function () { b.disabled = false; b.replaceChildren.apply(b, inside); });
    };
    return b;
  }

  // Janela de baixo para cima. build(close) devolve os elementos.
  function sheet(title, build, img) {
    var d = h("dialog", { "aria-label": title, class: img ? "photo" : "" });
    function close() { d.close(); }
    d.onclose = function () { d.remove(); };
    if (img) d.append(h("img", { class: "hero", src: photo(img), alt: "" }), h("button", { type: "button", class: "close", "aria-label": "Voltar", onclick: close }, icon("x", 20)));
    d.append(h("div", { class: "head" }, h("div", {}, h("h1", {}, title)), !img && h("button", { type: "button", class: "small", onclick: close }, "Voltar")));
    d.append.apply(d, build(close));
    document.body.append(d);
    d.showModal();
    return d;
  }

  var STATUS = { new: "Recebido", preparing: "Em preparo", ready: "Pronto", delivered: "Entregue", sent: "Enviado", cancelled: "Cancelado" };

  // Fila da cozinha para o cliente. queue = { places: { pedido: posição }, sectors: { setor: [{ label, at }] } } ou null.
  var redrawQueue = null; // janela da fila aberta: a página chama a cada atualização
  function queueSheet(o, queue) {
    var d = sheet("Fila de pedidos", function () { return [h("ol", { class: "queue num" })]; });
    d.className = "fila"; // a página continua atualizando com ela aberta
    redrawQueue = function (q) {
      if (!d.open) return;
      if (!q || !q.places[o.id]) return d.close(); // já ficou pronto
      d.querySelector("ol").replaceChildren.apply(d.querySelector("ol"), q.sectors[o.sector].map(function (r, n) {
        var me = n + 1 === q.places[o.id];
        return h("li", { class: me ? "me" : "", "aria-current": me && "true" }, h("b", {}, n + 1 + "º"), h("span", {}, r.label + (me ? " · você" : "")), time(r.at));
      }));
    };
    redrawQueue(queue);
  }

  // steps: linha do tempo para o cliente ("pickup" = retirada, que ainda termina em Entregue); sem ela, só o selo da situação. queue: mostra a posição e abre a fila.
  function orderCard(o, extra, steps, queue) {
    var flow = ["new", "preparing", "ready"].concat(steps === "pickup" ? "delivered" : []), at = flow.indexOf(o.status), live = steps && at >= 0 && at < flow.length - 1;
    return h("section", { class: "card" },
      h("div", { class: "row" }, h("span", { class: "muted num" }, h("b", { style: "color:var(--ink);font-size:16px" }, "Pedido nº " + o.number), " · " + time(o.created_at) + (!steps && o.by ? " · " + o.by : "")), !live && h("span", { class: "tag " + o.status }, STATUS[o.status])),
      o.guest && h("p", { class: "muted guest" }, "Pedido de ", h("b", {}, o.guest)),
      o.notes && h("p", { class: "note", style: "margin-top:4px;overflow-wrap:anywhere" }, "Obs.: " + o.notes),
      live && h("div", { class: "steps", role: "img", "aria-label": "Situação: " + STATUS[o.status] }, flow.map(function (f, n) { return h("span", { class: n < at ? "past" : n === at ? "now" : "" }, STATUS[f]); })),
      queue && queue.places[o.id] && button(queue.places[o.id] + "º na fila · Ver fila", "full place num", function () { queueSheet(o, queue); }, "clock"),
      o.items.map(function (i) {
        return h("div", { class: "lines" + (i.cancelled ? " gone" : "") }, h("b", { class: "num" }, i.qty + "x"),
          h("span", {}, i.name, optionText(i.options), i.notes ? h("span", { class: "note" }, i.notes) : null), h("span", { class: "num" }, brl(i.total)));
      }), extra);
  }

  function totals(tab, extra) {
    function line(a, v, big) { return h("div", { class: "row num" + (big ? " big" : "") }, h("span", {}, a), h("span", {}, v)); }
    return h("section", { class: "card sum" },
      line("Consumo", brl(tab.subtotal)),
      tab.discount > 0 && line("Desconto", "− " + brl(tab.discount)),
      tab.service > 0 && line("Taxa de serviço opcional (" + Number(tab.service_pct) + "%)", brl(tab.service)),
      tab.paid > 0 && line("Total", brl(tab.total)),
      tab.paid > 0 && line("Já pago", "− " + brl(tab.paid)),
      tab.paid > 0 ? line("Falta pagar", brl(tab.total - tab.paid), true) : line("Total", brl(tab.total), true), extra);
  }

  // Consumo de cada pessoa (itens não cancelados, sem taxa); "Sem nome" fica por último.
  function guests(orders) {
    var list = [];
    orders.forEach(function (o) {
      var key = sameName(o.guest);
      o.items.forEach(function (i) {
        if (i.cancelled || o.status === "cancelled") return;
        var g = list.find(function (x) { return x.key === key; });
        if (!g) list.push(g = { key: key, name: key ? o.guest.trim() : "Sem nome", total: 0 });
        g.total += Number(i.total) || 0;
      });
    });
    return list.sort(function (a, b) { return !a.key - !b.key; });
  }
  function byGuest(tab, me) {
    var list = guests(tab.orders), mine = sameName(me);
    if (!list.some(function (g) { return g.key; })) return null;
    return h("section", { class: "card guests" }, h("h2", {}, "Por pessoa"), h("p", { class: "muted" }, "Consumo por pessoa, sem taxa de serviço."),
      list.map(function (g) {
        var you = mine && g.key === mine;
        return h("div", { class: "row num" + (you ? " me" : "") }, h("span", {}, g.name, you && h("span", { class: "tag" }, "você")), h("span", {}, brl(g.total)));
      }));
  }

  // ---- Complementos: mesmas regras de lib-pdv.js (aqui não há bundle). O banco confere de novo.
  function pickQty(picks, id) { var p = picks.find(function (x) { return x.id === id; }); return p ? p.qty : 0; }
  function groupQty(g, picks) { return g.options.reduce(function (s, o) { return s + pickQty(picks, o.id); }, 0); }
  function pick(g, picks, id, delta) {
    if (delta > 0 && g.max === 1) return picks.filter(function (p) { return !g.options.some(function (o) { return o.id === p.id; }); }).concat({ id: id, qty: 1 });
    if (delta > 0 && groupQty(g, picks) >= g.max) return picks;
    var n = pickQty(picks, id) + delta, rest = picks.filter(function (p) { return p.id !== id; });
    return n > 0 ? rest.concat({ id: id, qty: n }) : rest;
  }
  function picked(item, picks) {
    return (item.options || []).flatMap(function (g) {
      return g.options.filter(function (o) { return pickQty(picks, o.id); }).map(function (o) { return { group: g.name, name: o.name, price: o.price, qty: pickQty(picks, o.id) }; });
    });
  }
  function unitPrice(item, picks) { return Math.round(picked(item, picks).reduce(function (s, o) { return s + o.price * o.qty; }, Number(item.price)) * 100) / 100; }
  function optionLines(options) {
    var groups = new Map();
    (options || []).forEach(function (o) { groups.set(o.group, (groups.get(o.group) || []).concat((o.qty > 1 ? o.qty + "x " : "") + o.name)); });
    return Array.from(groups).map(function (g) { return g[0].replace(/[\s:.?!]+$/, "") + ": " + g[1].join(", "); });
  }
  function optionText(options) { return optionLines(options).map(function (t) { return h("span", { class: "opt" }, t); }); }
  function soldOut(i) { return !i.available || (i.options || []).some(function (g) { return g.min > 0 && !g.options.some(function (o) { return o.available; }); }); }
  function priceText(i) {
    var price = Number(i.price), from = false;
    (i.options || []).forEach(function (g) {
      var ps = g.options.filter(function (o) { return o.available; }).map(function (o) { return Number(o.price); });
      if (!g.min || !ps.length) return;
      var lo = Math.min.apply(null, ps), hi = Math.max.apply(null, ps);
      price += lo * g.min; from = from || (hi > 0 && (g.max > g.min || lo !== hi));
    });
    return (from ? "a partir de " : "") + brl(price);
  }

  // Carrinho: { chave: { id, qty, notes, options } }; a chave é o item + complementos. A chave do pedido só muda quando o carrinho muda,
  // então reenviar depois de uma queda de sinal não duplica.
  // store = nome no aparelho: o carrinho volta se o celular recarregar a página (vale 2 horas). Sem store, só na memória.
  function Cart(store) {
    var self = { lines: {}, obs: "", key: crypto.randomUUID(), onchange: function () {} };
    function save() {
      if (!store) return;
      try { if (self.count()) localStorage.setItem(store, JSON.stringify({ at: Date.now(), key: self.key, lines: self.lines })); else localStorage.removeItem(store); } catch (e) {}
    }
    // Uma vez, com o cardápio já carregado: o que saiu dele ou esgotou não volta. Mantém a chave, para não duplicar pedido já enviado.
    self.restore = function (menu) {
      if (!store) return;
      var old = null;
      try { old = JSON.parse(localStorage.getItem(store)); } catch (e) {}
      if (!old || !old.lines || Date.now() - old.at > 2 * 3600000) return;
      var keys = Object.keys(old.lines), good = keys.filter(function (k) {
        var l = old.lines[k], i = menu.find(function (x) { return x.id === l.id; });
        return i && !soldOut(i) && l.options.every(function (p) { return (i.options || []).some(function (g) { return g.options.some(function (o) { return o.id === p.id && o.available; }); }); });
      });
      good.forEach(function (k) { self.lines[k] = old.lines[k]; });
      if (good.length === keys.length) self.key = old.key;
      save();
    };
    self.set = function (key, qty, id, options) {
      if (qty <= 0) delete self.lines[key]; else self.lines[key] = Object.assign({ id: id || key, notes: "", options: options || [] }, self.lines[key], { qty: Math.min(99, qty) });
      self.key = crypto.randomUUID(); save(); self.onchange();
    };
    self.note = function (id, text) { if (self.lines[id]) { self.lines[id].notes = text; self.key = crypto.randomUUID(); save(); } };
    self.setObs = function (text) { self.obs = text; self.key = crypto.randomUUID(); }; // observação do pedido inteiro
    self.clear = function () { self.lines = {}; self.obs = ""; self.key = crypto.randomUUID(); save(); self.onchange(); };
    self.items = function () { return Object.keys(self.lines).map(function (k) { return self.lines[k]; }); };
    self.qtyOf = function (id) { return self.items().reduce(function (s, l) { return s + (l.id === id ? l.qty : 0); }, 0); };
    self.count = function () { return self.items().reduce(function (s, l) { return s + l.qty; }, 0); };
    self.total = function (menu) { return self.items().reduce(function (s, l) { var i = menu.find(function (x) { return x.id === l.id; }); return s + (i ? l.qty * unitPrice(i, l.options) : 0); }, 0); };
    return self;
  }

  function qty(cart, item, redraw, key) {
    key = key || item.id;
    var box = h("div", { class: "qty" });
    function draw() {
      box.className = cart.lines[key] ? "qty" : "act";
      var n = cart.lines[key] ? cart.lines[key].qty : 0;
      box.replaceChildren.apply(box, [
        n > 0 && h("button", { type: "button", "aria-label": "Tirar um " + item.name, onclick: function () { cart.set(key, n - 1); draw(); if (redraw) redraw(); } }, icon("minus", 16)),
        n > 0 && h("b", {}, String(n)),
        h("button", { type: "button", "aria-label": "Adicionar " + item.name, onclick: function () { cart.set(key, n + 1); draw(); if (redraw) redraw(); } }, icon("plus", 16)),
      ].filter(Boolean));
    }
    draw();
    return box;
  }

  // Escolha dos complementos; cada combinação vira uma linha do carrinho.
  // cart null = só leitura: mostra as opções, sem escolher.
  function optionsSheet(item, cart, done) {
    var picks = [];
    function rule(g) { return g.min === g.max ? "Escolha " + g.min : g.min ? (g.max >= 50 ? "Escolha pelo menos " + g.min : "Escolha de " + g.min + " a " + g.max) : g.max >= 50 ? "Opcional" : "Opcional, até " + g.max; }
    sheet(item.name, function (close) {
      var body = h("div");
      function option(g, o, full) {
        var q = pickQty(picks, o.id);
        function change(delta) { return function () { picks = pick(g, picks, o.id, delta); draw(); }; }
        var text = h("span", {}, o.name, (!o.available || o.price > 0) && h("small", { class: "num" }, o.available ? "+ " + brl(o.price) : "Esgotado"));
        var img = o.photo && h("img", { src: photo(o.photo), alt: "" });
        if (!cart) return h("div", { class: "pick view" }, img, text);
        return h("div", { class: "pick" + (q ? " on" : "") },
          h("button", { type: "button", disabled: !o.available || (full && !q), "aria-pressed": String(q > 0), onclick: change(g.max === 1 && q && !g.min ? -1 : 1) },
            h("i", { class: g.max === 1 ? "one" : "" }, q > 0 && icon("check", 13)),
            img, text),
          q > 0 && g.max > 1 && h("div", { class: "qty" }, h("button", { type: "button", "aria-label": "Tirar um " + o.name, onclick: change(-1) }, icon("minus", 16)), h("b", {}, String(q)),
            h("button", { type: "button", "aria-label": "Mais um " + o.name, disabled: full, onclick: change(1) }, icon("plus", 16))));
      }
      function draw() {
        var missing = item.options.filter(function (g) { return groupQty(g, picks) < g.min; });
        var groups = item.options.map(function (g) {
          var n = groupQty(g, picks);
          var done = n > 0 && n >= g.min;
          return h("section", { class: "group" },
            h("div", { class: "row" }, h("h2", {}, g.name, h("span", { class: "rule num" }, rule(g) + (g.max > 1 && n ? " · " + n + (n === 1 ? " escolhido" : " escolhidos") : ""))),
              cart && h("span", { class: "tag" + (done ? " done" : g.min ? " need" : "") }, done ? "Escolhido" : g.min ? "Obrigatório" : "Opcional")),
            g.options.map(function (o) { return option(g, o, g.max > 1 && n >= g.max); }));
        });
        var add = cart && button(missing.length ? "Falta escolher: " + missing[0].name : "Adicionar · " + brl(unitPrice(item, picks)), "primary full num", function () {
          // Falta escolha obrigatória: leva até o grupo.
          if (missing.length) {
            var el = body.querySelectorAll(".group")[item.options.indexOf(missing[0])];
            el.scrollIntoView({ behavior: "smooth" });
            var first = el.querySelector("button:not(:disabled)");
            if (first) first.focus({ preventScroll: true });
            return;
          }
          var key = item.id + "|" + picks.map(function (p) { return p.id + ":" + p.qty; }).sort().join(",");
          cart.set(key, (cart.lines[key] ? cart.lines[key].qty : 0) + 1, item.id, picks);
          close(); done();
        });
        body.replaceChildren.apply(body, [item.description ? h("p", { class: "muted", style: "padding-bottom:14px" }, item.description) : ""].concat(groups, add ? h("div", { class: "foot" }, add) : []));
      }
      draw();
      return [body];
    }, item.photo);
  }

  // Cardápio inteiro, uma seção por categoria; os botões do topo levam até ela.
  // cart null = só leitura. opts: search e tiles (garçom), stars (cliente: mostra destaques e esconde esgotados),
  // nav guarda a categoria à vista quando a tela é redesenhada.
  function menuView(menu, cart, opts) {
    var root = h("div"), list = h("div"), chips = h("nav", { class: "chips", "aria-label": "Categorias" }), cats = [], nav = opts.nav, term = "", search = null;
    if (opts.stars) menu = menu.filter(function (i) { return !soldOut(i); }).map(function (i) {
      return Object.assign({}, i, { options: (i.options || []).map(function (g) { return Object.assign({}, g, { options: g.options.filter(function (o) { return o.available; }) }); }).filter(function (g) { return g.options.length; }) });
    });
    menu.forEach(function (i) { if (cats.indexOf(i.category) < 0) cats.push(i.category); });
    function norm(s) { return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(); }
    if (cats.indexOf(nav.cat) < 0) nav.cat = cats[0];
    function options(i) { return i.options && i.options.length; }
    function choose(i, redraw) { return function () { if (options(i)) optionsSheet(i, cart, redraw); else { cart.set(i.id, (cart.lines[i.id] ? cart.lines[i.id].qty : 0) + 1); redraw(); } }; }

    // Item com complementos: o cartão inteiro abre a escolha (o botão "more" se estica sobre ele).
    function more(i, redraw) {
      var n = i.options.reduce(function (s, g) { return s + g.options.filter(function (o) { return o.available; }).length; }, 0);
      var label = n + (n === 1 ? " opção · " : " opções · ") + (cart ? "Escolher" : "Ver");
      var b = button(label, "more", function () { optionsSheet(i, cart, redraw); });
      b.setAttribute("aria-label", i.name + ": " + label);
      return b;
    }

    function item(i) {
      var pickable = !!options(i), box = h("div", { class: "pic" }), desc = i.description && h("p", { class: "desc", onclick: function () { desc.classList.toggle("open"); } }, i.description);
      function draw() {
        var n = cart ? cart.qtyOf(i.id) : 0;
        box.replaceChildren.apply(box, [i.photo && h("img", { src: photo(i.photo), alt: "" }),
          cart && (options(i) ? h("div", { class: "act" }, h("button", { type: "button", class: n ? "on num" : "", "aria-label": "Escolher " + i.name + (n ? ", " + n + " no pedido" : ""), onclick: choose(i, draw) }, n ? String(n) : icon("plus", 18)))
            : h("div", { class: "act" }, qty(cart, i)))].filter(Boolean));
      }
      draw();
      return h("div", { class: "item" + (pickable ? " pickable" : "") }, h("div", { class: "txt" }, h("b", {}, i.name), desc, h("p", { class: "num" }, priceText(i)), pickable && more(i, draw)), box);
    }
    function tile(i) {
      var off = soldOut(i), b = h("button", { type: "button", disabled: off || !cart, "aria-label": "Adicionar " + i.name, onclick: choose(i, draw) });
      function draw() {
        var n = cart ? cart.qtyOf(i.id) : 0;
        b.className = n ? "on" : "";
        b.replaceChildren.apply(b, [i.photo ? h("img", { src: photo(i.photo), alt: "" }) : h("i"), h("b", {}, i.name), h("span", { class: "num" }, off ? "Esgotado" : priceText(i)), n > 0 && h("em", { class: "num" }, String(n))].filter(Boolean));
      }
      draw();
      return b;
    }

    function draw() {
      list.replaceChildren.apply(list, cats.flatMap(function (c) {
        var items = menu.filter(function (i) { return i.category === c && norm(i.name + " " + c).indexOf(norm(term)) >= 0; });
        return items.length ? [h("section", { class: "sec", "data-cat": c }, h("h2", {}, c), opts.tiles ? h("div", { class: "tiles" }, items.map(tile)) : items.map(item))] : [];
      }));
      if (!list.children.length) list.append(h("p", { class: "muted", style: "padding:40px 0;text-align:center" }, menu.length ? "Nada encontrado." : "O cardápio ainda está vazio."));
    }
    function mark() {
      Array.from(chips.children).forEach(function (b) {
        var on = b.textContent === nav.cat;
        b.setAttribute("aria-pressed", String(on));
        if (on) chips.scrollLeft = b.offsetLeft - (chips.clientWidth - b.offsetWidth) / 2;
      });
    }
    cats.forEach(function (c) {
      chips.append(h("button", { type: "button", onclick: function () {
        if (term) { term = ""; search.value = ""; draw(); }
        var el = Array.from(list.children).find(function (s) { return s.dataset.cat === c; });
        if (el) el.scrollIntoView();
        nav.cat = c; mark();
      } }, c));
    });
    window.onscroll = function () {
      if (!root.isConnected) return;
      var seen = Array.from(list.children).filter(function (s) { return s.dataset.cat && s.getBoundingClientRect().top <= 170; }).pop();
      if (seen && seen.dataset.cat !== nav.cat) { nav.cat = seen.dataset.cat; mark(); }
    };
    draw();
    var stars = opts.stars ? menu.filter(function (i) { return i.featured && i.photo; }) : [];
    if (stars.length) root.append(h("h2", { class: "lead" }, "Para começar"), h("div", { class: "stars" }, stars.map(function (i) {
      var tap = cart || options(i);
      return h("button", { type: "button", disabled: !tap, style: tap ? "" : "opacity:1", onclick: tap && choose(i, function () { draw(); toast(i.name + " no pedido"); }) }, h("img", { src: photo(i.photo), alt: "" }), h("b", {}, i.name), h("span", { class: "num" }, priceText(i)));
    })));
    if (cats.length > 1) root.append(chips);
    if (opts.search) root.append(h("div", { class: "find" }, search = h("input", { type: "search", placeholder: "Buscar item", "aria-label": "Buscar item", oninput: function () { term = this.value.trim(); draw(); } })));
    root.append(list);
    requestAnimationFrame(mark);
    return root;
  }

  // Campo da observação do pedido inteiro.
  function obsField(value, oninput) {
    return h("label", {}, h("span", {}, "Observações do pedido"), h("textarea", { rows: 2, maxlength: 200, placeholder: "Ex.: alergia a camarão, servir tudo junto", oninput: function () { oninput(this.value); } }, value));
  }

  // Revisão do pedido com observações. send(cart, way, guest) devolve promise com { number }.
  // guest { label, value, required, names, missing, top } = campo do nome no fim (top: antes dos itens); names viram botões de um toque.
  // opts.obs (garcom.html): mostra o campo Observações do pedido inteiro, guardado em cart.obs.
  // opts (cardapio.html): title, ways [{ id, name, hint, off }] = como receber, obrigatório; send = texto do botão.
  function reviewOrder(menu, cart, note, send, done, opts) {
    opts = opts || {};
    var way = null;
    sheet("Conferir pedido", function (close) {
      var body = h("div"), foot = h("div", { class: "foot stack near" }), g = opts.guest, name = null, who = "";
      // Fora de draw(): digitar não perde o foco quando o pedido é redesenhado.
      if (g) {
        var picks = (g.names || []).map(function (n) { return button(n, "small", function () { name.value = n; mark(); }); });
        var mark = function () { picks.forEach(function (b, n) { b.setAttribute("aria-pressed", String(sameName(name.value) === sameName(g.names[n]))); }); };
        name = h("input", { maxlength: 40, autocomplete: "given-name", value: g.value || "", oninput: mark });
        who = h("section", { class: "group stack near" }, h("label", {}, h("span", {}, g.label), name),
          picks.length ? h("div", { class: "names" }, picks) : null);
        mark();
      }
      function waysView() {
        return h("section", { class: "group", role: "radiogroup", "aria-label": opts.title }, h("h2", { style: "padding-bottom:10px" }, opts.title), opts.ways.map(function (w) {
          var on = way === w.id;
          return h("div", { class: "pick" + (on ? " on" : "") }, h("button", { type: "button", role: "radio", "aria-checked": String(on), disabled: w.off, onclick: function () { way = w.id; draw(); } },
            h("i", { class: "one" }, on && icon("check", 13)), h("span", {}, w.name, h("small", {}, w.hint))));
        }));
      }
      function draw() {
        var lines = Object.keys(cart.lines).map(function (k) { return { key: k, line: cart.lines[k], item: menu.find(function (i) { return i.id === cart.lines[k].id; }) }; }).filter(function (l) { return l.item; });
        if (!lines.length) { close(); return; }
        body.replaceChildren.apply(body, lines.map(function (l) {
          var i = l.item;
          return h("div", { class: "line" },
            h("div", { class: "row" }, i.photo && h("img", { src: photo(i.photo), alt: "" }), h("span", {}, h("b", {}, i.name), optionText(picked(i, l.line.options)), h("span", { class: "num muted" }, brl(unitPrice(i, l.line.options) * l.line.qty))), qty(cart, i, draw, l.key)),
            h("input", { maxlength: 200, placeholder: "Observação (ex.: sem cebola)", "aria-label": "Observação de " + i.name, value: l.line.notes, oninput: function () { cart.note(l.key, this.value); } }));
        }).concat(opts.ways ? waysView() : []));
        foot.replaceChildren(h("div", { class: "sum" }, h("div", { class: "row num big" }, h("span", {}, "Total do pedido"), h("span", {}, brl(cart.total(menu))))), note ? h("p", { class: "muted" }, note) : "",
          opts.ways && !way ? h("button", { type: "button", class: "primary full", disabled: true }, "Escolha como receber") : button(opts.send || "Enviar pedido", "primary full", function () {
            var guest = name ? name.value.trim() : undefined;
            if (g && g.required && !guest) { name.focus(); toast(g.missing || "Digite seu nome para enviar."); return; }
            return send(cart, way, guest).then(function (out) { cart.clear(); close(); toast("Pedido nº " + out.number + " enviado"); done(); });
          }));
      }
      draw();
      var obs = opts.obs ? h("section", { class: "group" }, obsField(cart.obs, cart.setObs)) : ""; // fora de draw(), como o nome
      return g && g.top ? [who, body, obs, foot] : [body, who, obs, foot];
    });
  }

  // Botão "Conferir pedido" com a quantidade e o total.
  function cartButton(cart, menu, onclick) {
    return h("button", { type: "button", class: "primary num go", onclick: onclick }, h("em", {}, String(cart.count())), h("span", {}, "Conferir pedido"), brl(cart.total(menu)));
  }

  window.PDV = { paint: paint, brandMark: brandMark, icon: icon, photo: photo, ink: ink, cartButton: cartButton, h: h, call: call, brl: brl, time: time, toast: toast, button: button, sheet: sheet, orderCard: orderCard, updateQueue: function (q) { if (redrawQueue) redrawQueue(q); }, totals: totals, byGuest: byGuest, guestNames: function (orders) { return guests(orders).filter(function (g) { return g.key; }).map(function (g) { return g.name; }); }, Cart: Cart, menuView: menuView, obsField: obsField, reviewOrder: reviewOrder };
})();
