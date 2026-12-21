// Peças comuns de mesa.html (cliente) e garcom.html (garçom). Fala só com a edge function `pdv`.
(function () {
  var BASE = "https://dnvrerivultswuirxnns.supabase.co";

  // Monta elementos com textContent: nada vindo do servidor vira HTML.
  function h(tag, props) {
    var n = document.createElement(tag);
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
    return fetch(BASE + "/functions/v1/pdv", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(Object.assign({}, data, { action: action })) })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (r.ok) return j;
          var e = new Error(j.error || "Não deu certo. Tente de novo."); e.status = r.status; throw e;
        });
      }, function () { throw new Error("Sem conexão. Confira a internet e tente de novo."); });
  }

  function brl(v) { return (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }); }
  function time(iso) { return new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }); }

  function toast(text) {
    document.querySelectorAll(".toast").forEach(function (t) { t.remove(); });
    var t = h("div", { class: "toast", role: "status" }, text);
    (document.querySelector("dialog[open]") || document.body).append(t);
    setTimeout(function () { t.remove(); }, 4000);
  }

  // Botão com trava de duplo toque e "Carregando…". fn devolve uma promise; o erro vira aviso.
  function button(label, cls, fn) {
    var b = h("button", { type: "button", class: cls || "" }, label);
    b.onclick = function () {
      if (b.disabled) return;
      b.disabled = true; b.textContent = "Carregando…";
      Promise.resolve().then(fn).catch(function (e) { toast(e.message); }).then(function () { b.disabled = false; b.textContent = label; });
    };
    return b;
  }

  // Janela de baixo para cima. build(close) devolve os elementos.
  function sheet(title, build) {
    var d = h("dialog", { "aria-label": title });
    function close() { d.close(); }
    d.onclose = function () { d.remove(); };
    d.append(h("div", { class: "head" }, h("div", {}, h("h1", {}, title)), h("button", { type: "button", class: "small", onclick: close }, "Voltar")));
    d.append.apply(d, build(close));
    document.body.append(d);
    d.showModal();
    return d;
  }

  var STATUS = { new: "Recebido", preparing: "Em preparo", ready: "Pronto", delivered: "Entregue", cancelled: "Cancelado" };

  function orderCard(o, extra) {
    return h("div", { class: "card stack" },
      h("div", { class: "row" }, h("span", { class: "muted num" }, "Pedido nº " + o.number + " · " + time(o.created_at) + (o.by ? " · " + o.by : "")), h("span", { class: "tag " + o.status }, STATUS[o.status])),
      o.items.map(function (i) {
        return h("div", { class: "row" + (i.cancelled ? " gone" : "") },
          h("span", {}, h("b", { class: "num" }, i.qty + "x "), i.name, optionText(i.options), i.notes ? h("span", { class: "opt" }, i.notes) : null),
          h("span", { class: "num" }, brl(i.total)));
      }), extra);
  }

  function totals(tab) {
    function line(a, v, strong) { return h("div", { class: "row num" }, h(strong ? "b" : "span", {}, a), h(strong ? "b" : "span", {}, v)); }
    return h("div", { class: "card stack" },
      line("Consumo", brl(tab.subtotal)),
      tab.discount > 0 && line("Desconto", "− " + brl(tab.discount)),
      tab.service > 0 && line("Taxa de serviço opcional (" + Number(tab.service_pct) + "%)", brl(tab.service)),
      line("Total", brl(tab.total), true),
      tab.paid > 0 && line("Já pago", brl(tab.paid)),
      tab.paid > 0 && line("Falta pagar", brl(tab.total - tab.paid), true));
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
  function Cart() {
    var self = { lines: {}, key: crypto.randomUUID(), onchange: function () {} };
    self.set = function (key, qty, id, options) {
      if (qty <= 0) delete self.lines[key]; else self.lines[key] = Object.assign({ id: id || key, notes: "", options: options || [] }, self.lines[key], { qty: Math.min(99, qty) });
      self.key = crypto.randomUUID(); self.onchange();
    };
    self.note = function (id, text) { if (self.lines[id]) { self.lines[id].notes = text; self.key = crypto.randomUUID(); } };
    self.clear = function () { self.lines = {}; self.key = crypto.randomUUID(); self.onchange(); };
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
      var n = cart.lines[key] ? cart.lines[key].qty : 0;
      box.replaceChildren.apply(box, [
        n > 0 && h("button", { type: "button", "aria-label": "Tirar um " + item.name, onclick: function () { cart.set(key, n - 1); draw(); if (redraw) redraw(); } }, "−"),
        n > 0 && h("b", {}, String(n)),
        h("button", { type: "button", "aria-label": "Adicionar " + item.name, onclick: function () { cart.set(key, n + 1); draw(); if (redraw) redraw(); } }, "+"),
      ].filter(Boolean));
    }
    draw();
    return box;
  }

  // Escolha dos complementos; cada combinação vira uma linha do carrinho.
  function optionsSheet(item, cart, done) {
    var picks = [];
    function rule(g) { return g.min === g.max ? "Escolha " + g.min : g.min ? (g.max >= 50 ? "Escolha pelo menos " + g.min : "Escolha de " + g.min + " a " + g.max) : g.max >= 50 ? "Opcional" : "Opcional, até " + g.max; }
    sheet(item.name, function (close) {
      var body = h("div");
      function option(g, o, full) {
        var q = pickQty(picks, o.id);
        function change(delta) { return function () { picks = pick(g, picks, o.id, delta); draw(); }; }
        return h("div", { class: "pick" + (q ? " on" : "") },
          h("button", { type: "button", disabled: !o.available || (full && !q), "aria-pressed": String(q > 0), onclick: change(g.max === 1 && q && !g.min ? -1 : 1) },
            o.photo && h("img", { src: BASE + "/storage/v1/object/public/pdv-menu/" + o.photo, alt: "", loading: "lazy" }),
            h("span", {}, o.name, (!o.available || o.price > 0) && h("small", { class: "num" }, o.available ? "+ " + brl(o.price) : "Esgotado")),
            q > 0 && h("b", { class: "num" }, g.max === 1 ? "✓" : q + "x")),
          q > 0 && g.max > 1 && h("button", { type: "button", class: "less", "aria-label": "Tirar um " + o.name, onclick: change(-1) }, "−"));
      }
      function draw() {
        var missing = item.options.filter(function (g) { return groupQty(g, picks) < g.min; });
        var groups = item.options.map(function (g) {
          var n = groupQty(g, picks);
          return h("section", {},
            h("h2", {}, g.name, h("span", { class: "rule" + (n < g.min ? " need" : "") }, rule(g) + (g.max > 1 && n ? " · " + n + (n === 1 ? " escolhido" : " escolhidos") : ""))),
            g.options.map(function (o) { return option(g, o, g.max > 1 && n >= g.max); }));
        });
        var add = h("button", { type: "button", class: "primary full num", disabled: missing.length > 0, onclick: function () {
          var key = item.id + "|" + picks.map(function (p) { return p.id + ":" + p.qty; }).sort().join(",");
          cart.set(key, (cart.lines[key] ? cart.lines[key].qty : 0) + 1, item.id, picks);
          close(); done();
        } }, missing.length ? "Falta escolher: " + missing[0].name : "Adicionar " + brl(unitPrice(item, picks)));
        body.replaceChildren.apply(body, [item.description ? h("p", { class: "muted" }, item.description) : ""].concat(groups, h("div", { class: "foot" }, add)));
      }
      draw();
      return [body];
    });
  }

  // Cardápio em blocos de categoria (e busca, para o garçom). cart null = só leitura.
  // opts.nav guarda a categoria aberta quando a tela é redesenhada.
  function menuView(menu, cart, opts) {
    var root = h("div"), list = h("div"), cats = [], nav = opts.nav, term = "", search = null;
    menu.forEach(function (i) { if (cats.indexOf(i.category) < 0) cats.push(i.category); });
    function norm(s) { return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(); }
    if (cats.indexOf(nav.cat) < 0) nav.cat = null;
    function open(c) { nav.cat = c; term = ""; if (search) search.value = ""; draw(); scrollTo(0, 0); }
    function tile(c) {
      var items = menu.filter(function (i) { return i.category === c; }), first = items.find(function (i) { return i.photo; });
      return h("button", { type: "button", onclick: function () { open(c); } },
        first ? h("img", { src: BASE + "/storage/v1/object/public/pdv-menu/" + first.photo, alt: "", loading: "lazy" }) : h("i"),
        h("b", {}, c), h("span", {}, items.length + (items.length === 1 ? " item" : " itens")));
    }
    function draw() {
      drawChips();
      if (!term && !nav.cat && cats.length > 1) { list.replaceChildren(h("div", { class: "cats" }, cats.map(tile))); return; }
      list.replaceChildren.apply(list, cats.filter(function (c) { return term || !nav.cat || c === nav.cat; }).flatMap(function (c) {
        var items = menu.filter(function (i) { return i.category === c && norm(i.name).indexOf(norm(term)) >= 0; });
        if (!items.length) return [];
        return [h("h2", {}, c)].concat(items.map(function (i) {
          var off = soldOut(i), more = i.options && i.options.length, n = cart && more ? cart.qtyOf(i.id) : 0;
          return h("div", { class: "item" + (off ? " off" : "") },
            i.photo && h("img", { src: BASE + "/storage/v1/object/public/pdv-menu/" + i.photo, alt: "", loading: "lazy" }),
            h("div", {}, h("b", {}, i.name), i.description && h("p", { class: "desc" }, i.description), h("p", { class: "num" }, off ? "Esgotado" : priceText(i))),
            !off && cart && (more ? h("button", { type: "button", class: "small", onclick: function () { optionsSheet(i, cart, draw); } }, n ? "Escolher (" + n + ")" : "Escolher") : qty(cart, i)));
        }));
      }));
      if (!list.children.length) list.append(h("p", { class: "muted", style: "padding:24px 0;text-align:center" }, menu.length ? "Nada encontrado." : "O cardápio ainda está vazio."));
    }
    var chips = h("div", { class: "chips" });
    function drawChips() {
      chips.hidden = !!term || !nav.cat;
      chips.replaceChildren.apply(chips, [null].concat(cats).map(function (c) {
        return h("button", { type: "button", "aria-pressed": String(c === nav.cat), onclick: function () { open(c); } }, c || "← Categorias");
      }));
      requestAnimationFrame(function () { var on = chips.querySelector("[aria-pressed=true]"); if (on) chips.scrollLeft = on.offsetLeft - (chips.clientWidth - on.offsetWidth) / 2; });
    }
    draw();
    if (opts.search) root.append(search = h("input", { type: "search", placeholder: "Buscar item", "aria-label": "Buscar item", oninput: function () { term = this.value.trim(); draw(); } }));
    if (cats.length > 1) root.append(chips);
    root.append(list);
    return root;
  }

  // Revisão do pedido com observações. send() devolve promise com { number }.
  function reviewOrder(menu, cart, note, send, done) {
    sheet("Conferir pedido", function (close) {
      var body = h("div"), foot = h("div", { class: "stack", style: "margin-top:16px" });
      function draw() {
        var lines = Object.keys(cart.lines).map(function (k) { return { key: k, line: cart.lines[k], item: menu.find(function (i) { return i.id === cart.lines[k].id; }) }; }).filter(function (l) { return l.item; });
        if (!lines.length) { close(); return; }
        body.replaceChildren.apply(body, lines.map(function (l) {
          var i = l.item;
          return h("div", { class: "item", style: "flex-wrap:wrap" },
            h("div", {}, h("b", {}, i.name), optionText(picked(i, l.line.options)), h("p", { class: "num muted" }, brl(unitPrice(i, l.line.options) * l.line.qty))), qty(cart, i, draw, l.key),
            h("input", { maxlength: 200, placeholder: "Observação (ex.: sem cebola)", "aria-label": "Observação de " + i.name, value: l.line.notes, oninput: function () { cart.note(l.key, this.value); } }));
        }));
        foot.replaceChildren(h("div", { class: "row num" }, h("b", {}, "Total do pedido"), h("b", {}, brl(cart.total(menu)))), note ? h("p", { class: "muted" }, note) : "",
          button("Enviar pedido", "primary full", function () {
            return send(cart).then(function (out) { cart.clear(); close(); toast("Pedido nº " + out.number + " enviado"); done(); });
          }));
      }
      draw();
      return [body, foot];
    });
  }

  window.PDV = { h: h, call: call, brl: brl, time: time, toast: toast, button: button, sheet: sheet, orderCard: orderCard, totals: totals, Cart: Cart, menuView: menuView, reviewOrder: reviewOrder };
})();
