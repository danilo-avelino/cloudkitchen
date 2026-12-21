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
          h("span", {}, h("b", { class: "num" }, i.qty + "x "), i.name, i.notes ? h("span", { class: "muted" }, " · " + i.notes) : null),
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

  // Carrinho: { id: { qty, notes } }. A chave do pedido só muda quando o carrinho muda,
  // então reenviar depois de uma queda de sinal não duplica.
  function Cart() {
    var self = { lines: {}, key: crypto.randomUUID(), onchange: function () {} };
    self.set = function (id, qty) {
      if (qty <= 0) delete self.lines[id]; else self.lines[id] = { qty: Math.min(99, qty), notes: self.lines[id] ? self.lines[id].notes : "" };
      self.key = crypto.randomUUID(); self.onchange();
    };
    self.note = function (id, text) { if (self.lines[id]) { self.lines[id].notes = text; self.key = crypto.randomUUID(); } };
    self.clear = function () { self.lines = {}; self.key = crypto.randomUUID(); self.onchange(); };
    self.items = function () { return Object.keys(self.lines).map(function (id) { return { id: id, qty: self.lines[id].qty, notes: self.lines[id].notes }; }); };
    self.count = function () { return self.items().reduce(function (s, l) { return s + l.qty; }, 0); };
    self.total = function (menu) { return menu.reduce(function (s, i) { return s + (self.lines[i.id] ? self.lines[i.id].qty * i.price : 0); }, 0); };
    return self;
  }

  function qty(cart, item, redraw) {
    var box = h("div", { class: "qty" });
    function draw() {
      var n = cart.lines[item.id] ? cart.lines[item.id].qty : 0;
      box.replaceChildren.apply(box, [
        n > 0 && h("button", { type: "button", "aria-label": "Tirar um " + item.name, onclick: function () { cart.set(item.id, n - 1); draw(); if (redraw) redraw(); } }, "−"),
        n > 0 && h("b", {}, String(n)),
        h("button", { type: "button", "aria-label": "Adicionar " + item.name, onclick: function () { cart.set(item.id, n + 1); draw(); if (redraw) redraw(); } }, "+"),
      ].filter(Boolean));
    }
    draw();
    return box;
  }

  // Cardápio em blocos de categoria (e busca, para o garçom). cart null = só leitura.
  // opts.nav guarda a categoria aberta quando a tela é redesenhada.
  function menuView(menu, cart, opts) {
    var root = h("div"), list = h("div"), cats = [], nav = opts.nav, term = "", search = null;
    menu.forEach(function (i) { if (cats.indexOf(i.category) < 0) cats.push(i.category); });
    function norm(s) { return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(); }
    if (cats.indexOf(nav.cat) < 0) nav.cat = null;
    function pick(c) { nav.cat = c; term = ""; if (search) search.value = ""; draw(); scrollTo(0, 0); }
    function tile(c) {
      var items = menu.filter(function (i) { return i.category === c; }), first = items.find(function (i) { return i.photo; });
      return h("button", { type: "button", onclick: function () { pick(c); } },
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
          return h("div", { class: "item" + (i.available ? "" : " off") },
            i.photo && opts.photos && h("img", { src: BASE + "/storage/v1/object/public/pdv-menu/" + i.photo, alt: "", loading: "lazy" }),
            h("div", {}, h("b", {}, i.name), i.description && h("p", { class: "desc" }, i.description), h("p", { class: "num" }, i.available ? brl(i.price) : "Esgotado")),
            i.available && cart && qty(cart, i));
        }));
      }));
      if (!list.children.length) list.append(h("p", { class: "muted", style: "padding:24px 0;text-align:center" }, menu.length ? "Nada encontrado." : "O cardápio ainda está vazio."));
    }
    var chips = h("div", { class: "chips" });
    function drawChips() {
      chips.hidden = !!term || !nav.cat;
      chips.replaceChildren.apply(chips, [null].concat(cats).map(function (c) {
        return h("button", { type: "button", "aria-pressed": String(c === nav.cat), onclick: function () { pick(c); } }, c || "← Categorias");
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
        var lines = menu.filter(function (i) { return cart.lines[i.id]; });
        if (!lines.length) { close(); return; }
        body.replaceChildren.apply(body, lines.map(function (i) {
          return h("div", { class: "item", style: "flex-wrap:wrap" },
            h("div", {}, h("b", {}, i.name), h("p", { class: "num muted" }, brl(i.price * cart.lines[i.id].qty))), qty(cart, i, draw),
            h("input", { maxlength: 200, placeholder: "Observação (ex.: sem cebola)", "aria-label": "Observação de " + i.name, value: cart.lines[i.id].notes, oninput: function () { cart.note(i.id, this.value); } }));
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
