// page-recebimento-foto.jsx — Receber mercadoria pela foto da nota ou da notinha.
//
// 1. Fotos    → no celular a câmera abre direto e tira quantas precisar; no computador, escolhe arquivos.
//                Ao finalizar, todas vão juntas numa chamada da edge fn receipt-read (nada é gravado).
// 2. Conferir → cada linha da nota aparece ao lado do insumo; a pessoa marca "Bateu" ou "Não entra".
// 3. Entrada  → RPC stock_receipt_confirm: tudo ou nada, e guarda o casamento para a próxima nota.
// Casamento, unidades e junção de folhas em supabase/functions/receipt-read/nota.js.
// O que falta conferir fica salvo no aparelho. Usado no desktop e no celular (window.StockReceiptModal).

import { candidatos, canetaLonge, casar, chaveFornecedor, contaNaoFecha, fatorPadrao, juntarNotas, norm } from "./supabase/functions/receipt-read/nota.js";

const RECEB_TIPOS = "image/jpeg,image/png,image/webp,application/pdf";
const _rNum = (v) => { const s = String(v ?? "").trim(), n = Number(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s); return n > 0 ? n : null; };
const _rTxt = (n) => (n ? String(Math.round(n * 10000) / 10000).replace(".", ",") : "");
const _rBRL = (n) => (n == null ? "—" : Number(n).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));
const _rDia = (iso) => (iso.length === 10 ? iso.split("-").reverse().join("/") : new Date(iso).toLocaleDateString("pt-BR"));
const _rBase64 = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.split(",")[1]); r.onerror = () => no(new Error("Não foi possível abrir o arquivo.")); r.readAsDataURL(blob); });

// Câmera de tela cheia: tira uma foto atrás da outra e só entrega quando a pessoa finaliza.
function RecebCamera({ onFinalizar, onClose }) {
  const video = useRef(null), stream = useRef(null), entregou = useRef(false), ocupada = useRef(false);
  const [fotos, setFotos] = useState([]); // { id, file, nome, url }
  const [pronta, setPronta] = useState(false), [erro, setErro] = useState(null), [tirando, setTirando] = useState(false), [sair, setSair] = useState(false);
  const vivas = useRef(fotos); vivas.current = fotos;
  useEffect(() => {
    let saiu = false;
    const abre = async () => {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
        if (saiu) { s.getTracks().forEach((t) => t.stop()); return; }
        stream.current = s; video.current.srcObject = s;
        await video.current.play();
        if (!saiu) { setErro(null); setPronta(true); }
      } catch (e) { if (!saiu) setErro(e?.name === "NotAllowedError" ? "O navegador bloqueou a câmera. Libere nas permissões do site ou use o botão abaixo." : "Não foi possível abrir a câmera aqui. Use o botão abaixo."); }
    };
    // O celular pode desligar a câmera quando a pessoa troca de aplicativo.
    const voltou = () => { if (!document.hidden && stream.current?.getVideoTracks()[0]?.readyState === "ended") { setPronta(false); abre(); } };
    abre();
    document.addEventListener("visibilitychange", voltou);
    return () => {
      saiu = true; document.removeEventListener("visibilitychange", voltou);
      stream.current?.getTracks().forEach((t) => t.stop());
      if (!entregou.current) vivas.current.forEach((f) => URL.revokeObjectURL(f.url));
    };
  }, []);
  const guarda = (arquivos) => {
    setSair(false);
    setFotos((p) => [...p, ...arquivos.map((file, i) => ({ id: crypto.randomUUID(), file, nome: `Foto ${p.length + i + 1}`, url: URL.createObjectURL(file) }))]);
  };
  const tirar = async () => {
    if (ocupada.current) return;
    ocupada.current = true; setTirando(true);
    try {
      const v = video.current;
      let blob = null;
      // Vídeo de baixa resolução não serve para letra miúda: pede a foto de verdade, quando o aparelho deixa.
      if (window.ImageCapture && Math.max(v.videoWidth, v.videoHeight) < 2500) {
        blob = await Promise.race([new ImageCapture(stream.current.getVideoTracks()[0]).takePhoto(), new Promise((ok) => setTimeout(ok, 4000))]).catch(() => null);
      }
      if (!blob) {
        const c = document.createElement("canvas");
        c.width = v.videoWidth; c.height = v.videoHeight;
        c.getContext("2d").drawImage(v, 0, 0);
        blob = await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.9));
      }
      if (!blob) throw new Error();
      guarda([blob]); navigator.vibrate?.(40);
    } catch { window.showToast?.("A foto não saiu. Tente de novo.", { tone: "warn" }); }
    finally { ocupada.current = false; setTirando(false); }
  };
  const finalizar = () => { if (entregou.current) return; entregou.current = true; onFinalizar(fotos); };
  const fecha = () => (fotos.length && !sair ? setSair(true) : onClose());
  const n = fotos.length, claro = { color: "#fff", background: "rgba(255,255,255,.16)", border: "1px solid rgba(255,255,255,.35)" };
  return (
    <div role="dialog" aria-label="Fotografar notas" style={{ position: "fixed", inset: 0, zIndex: 250, display: "flex", flexDirection: "column", background: "#000", color: "#fff" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "calc(10px + env(safe-area-inset-top)) 14px 10px" }}>
        <button type="button" className="btn" onClick={fecha} aria-label="Fechar a câmera" style={claro}>{sair ? `Descartar ${n} foto(s)?` : <I.X size={18} style={{ color: "#fff", stroke: "#fff" }} />}</button>
        <span style={{ flex: 1, fontSize: 13, textAlign: "right" }}>Uma folha por foto, inteira e com luz</span>
      </div>
      <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
        <video ref={video} playsInline muted style={{ width: "100%", height: "100%", objectFit: "contain", opacity: tirando ? 0.35 : 1 }} />
        {(erro || !pronta) && (
          <div role={erro ? "alert" : "status"} style={{ position: "absolute", inset: 0, display: "grid", placeContent: "center", justifyItems: "center", gap: 14, padding: 24, textAlign: "center", fontSize: 14 }}>
            {erro || "Abrindo a câmera…"}
            {erro && (
              <label className="btn" data-variant="primary" style={{ position: "relative", height: 46 }}>
                <I.Camera size={16} /> Tirar foto
                <input type="file" accept="image/*" capture="environment" aria-label="Tirar foto" onChange={(e) => { guarda([...e.target.files]); e.target.value = ""; }} style={{ position: "absolute", inset: 0, width: "100%", opacity: 0 }} />
              </label>
            )}
          </div>
        )}
      </div>
      <div role="status" style={{ minHeight: 20, padding: "10px 14px 0", textAlign: "center", fontSize: 13.5, fontWeight: 600 }}>
        {tirando ? "Guardando a foto…" : n ? `${n} foto(s) guardada(s). Tire a próxima ou finalize.` : ""}
      </div>
      {n > 0 && (
        <div style={{ display: "flex", gap: 10, padding: "10px 14px 0", overflowX: "auto" }}>
          {[...fotos].reverse().map((f) => (
            <div key={f.id} style={{ position: "relative", flexShrink: 0, paddingTop: 6, paddingRight: 6 }}>
              <img src={f.url} alt={f.nome} style={{ display: "block", width: 48, height: 62, objectFit: "cover", borderRadius: 6, border: "1px solid rgba(255,255,255,.5)" }} />
              <button type="button" aria-label={`Apagar ${f.nome}`} onClick={() => { URL.revokeObjectURL(f.url); setFotos((p) => p.filter((x) => x.id !== f.id)); }}
                style={{ position: "absolute", top: 0, right: 0, width: 26, height: 26, display: "grid", placeItems: "center", borderRadius: 13, border: 0, background: "#fff", color: "#000" }}><I.X size={13} /></button>
            </div>
          ))}
        </div>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center", gap: 10, padding: "14px 14px calc(18px + env(safe-area-inset-bottom))" }}>
        <span />
        <button type="button" onClick={tirar} disabled={!pronta || tirando || !!erro} aria-label="Tirar foto" style={{ width: 70, height: 70, borderRadius: 35, border: "4px solid rgba(255,255,255,.45)", backgroundClip: "padding-box", background: "#fff", opacity: !pronta || tirando || erro ? 0.4 : 1 }} />
        <button type="button" className="btn" data-variant="primary" onClick={finalizar} disabled={!n || tirando} style={{ justifySelf: "end", height: 46 }}>Finalizar{n ? ` (${n})` : ""}</button>
      </div>
    </div>
  );
}

// Linha pronta para conferir: quantidade e custo já na unidade do estoque (texto, porque são editáveis).
function recebCalcula(l, fator) {
  // Entra o peso da caneta, se houver; o custo por unidade continua o da nota. c = 0: anotação ilegível, a pessoa digita.
  const q = l.q || l.c, entra = l.c ?? l.q;
  const exato = l.vu && (!l.vt || Math.abs(q * l.vu - l.vt) <= 0.02); // senão o total tem desconto ou acréscimo: vale ele
  const custo = q && fator && (l.vt || l.vu) ? (exato ? l.vu : l.vt / q) / fator : null;
  // Sem conversão segura, ou a conta da linha não fecha: pergunta quantas unidades chegaram e o valor total.
  if (!fator || !q || contaNaoFecha(l)) return { ...l, fator: "", qtd: "", custo: "", tot: _rTxt(l.vt), pergunta: true, ok: null };
  return { ...l, fator: _rTxt(fator), qtd: _rTxt(entra * fator), custo: _rTxt(custo), pergunta: false, ok: null };
}

// Resposta da pergunta → custo por unidade e a conversão que fica guardada para a próxima nota.
function recebResponde(l, troca) {
  const x = { ...l, ...troca }, qtd = _rNum(x.qtd), tot = _rNum(x.tot), q = l.c || l.q;
  return { ...x, custo: _rTxt(qtd && tot ? tot / qtd : null), fator: _rTxt(qtd && q && !contaNaoFecha(l) ? qtd / q : null) };
}

// Cadastro rápido do produto que ainda não existe. Nasce com saldo zero: a quantidade entra com a nota.
function RecebNovoInsumo({ l, insumos, categorias, tid, onClose, onCriado }) {
  const u = norm(l.un);
  const [nome, setNome] = useState(() => l.d.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase()));
  const [unit, setUnit] = useState(/^(kgs?|k|grs?|g)$/.test(u) ? "kg" : /^(l|lts?|litros?|ml)$/.test(u) ? "L" : "un");
  const [cat, setCat] = useState("");
  const [erro, setErro] = useState(null);
  const igual = insumos.find((x) => norm(x.name) === norm(nome));
  const criar = async () => {
    setErro(null);
    const { data, error } = await dbInsertStockItem(tid, { name: nome.trim(), unit, catId: cat || null, qty: 0, min: 0, max: 0, cost: _rNum(recebCalcula(l, fatorPadrao(l, { name: nome, unit })).custo) || 0 });
    if (error) { setErro(`Não foi possível criar: ${error.message}`); return; }
    window.showToast?.(`Insumo "${data.name}" criado`, { tone: "ok" });
    onCriado(data);
  };
  return (
    <div style={{ display: "grid", gap: 10, padding: 12, background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: 10 }}>
      <strong style={{ fontSize: 13 }}>Criar insumo novo</strong>
      <FormRow label="Nome no estoque"><input className="input" value={nome} onChange={(e) => setNome(e.target.value)} style={{ width: "100%" }} /></FormRow>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 10 }}>
        <FormRow label="Unidade do estoque">
          <select className="input" value={unit} onChange={(e) => setUnit(e.target.value)} style={{ width: "100%" }}>
            <option value="kg">kg</option><option value="L">L</option><option value="un">un</option>
          </select>
        </FormRow>
        <FormRow label="Categoria">
          <select className="input" value={cat} onChange={(e) => setCat(e.target.value)} style={{ width: "100%" }}>
            <option value="">Selecione…</option>
            {categorias.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </FormRow>
      </div>
      {(igual || erro) && <div role="alert" style={{ fontSize: 13, fontWeight: 600, color: "var(--crit)" }}>{igual ? `"${igual.name}" já existe. Escolha ele na lista.` : erro}</div>}
      <div style={{ display: "flex", gap: 8 }}>
        <CkBusyButton variant="primary" busyLabel="Criando…" onClick={criar} disabled={!nome.trim() || !!igual || (categorias.length > 0 && !cat)}>Criar insumo</CkBusyButton>
        <button type="button" className="btn" onClick={onClose}>Cancelar</button>
      </div>
    </div>
  );
}

function StockReceiptModal({ items, categorias = [], tid, mobile, onClose, onDone, onCreated }) {
  const guarda = `ck_receb_${tid}`;
  const insumos = useMemo(() => items.filter((i) => i.itemKind !== "transformed"), [items]);
  const [notas, setNotas] = useState(() => { try { return JSON.parse(localStorage.getItem(guarda) || "[]"); } catch { return []; } });
  const atual = useRef(notas);
  const memoria = useRef(null);
  const [fotos, setFotos] = useState([]);              // as que não deram certo: { id, nome, file, url, erro, tentar }
  const [camera, setCamera] = useState(mobile && !notas.length); // no celular abre direto; nota pendente vem antes
  const [processando, setProcessando] = useState(null); // texto do que está fazendo
  const [avisos, setAvisos] = useState([]);
  const [confirmando, setConfirmando] = useState(false);
  const [novo, setNovo] = useState(null);               // `${nota}:${linha}` com o cadastro de insumo aberto
  const [descarta, setDescarta] = useState(null);       // id da nota: o primeiro toque só pergunta

  const grava = (n) => {
    atual.current = n; setNotas(n);
    try { n.length ? localStorage.setItem(guarda, JSON.stringify(n)) : localStorage.removeItem(guarda); } catch { /* sem espaço: segue só na tela */ }
  };
  const prepara = (n) => ({
    ...n, id: n.id || crypto.randomUUID(),
    itens: n.itens.map((l) => {
      if ("itemId" in l) return l;
      const c = casar(l, insumos, memoria.current, chaveFornecedor(n));
      return { ...recebCalcula(l, c.fator), itemId: c.itemId, origem: c.origem };
    }),
  });
  const carregaMemoria = async () => {
    const { data, error } = await dbReceiptAliases(tid);
    if (error) setAvisos((a) => [...a, "Não consegui abrir as conferências anteriores. Confira os insumos com mais atenção."]);
    memoria.current = data || [];
  };

  // ---------- fotos ----------
  const tiraFoto = (f) => { URL.revokeObjectURL(f.url); setFotos((p) => p.filter((x) => x.id !== f.id)); };
  // Lê todas as fotos numa chamada só (de 10 em 10, se passar disso).
  const processa = async (lista) => {
    const ruins = [], respostas = [], prontas = [], fila = [...lista.entries()];
    // tentar = o problema não é a foto: dá para repetir com o mesmo arquivo.
    const falha = (f, erro, tentar) => ruins.push({ ...f, erro, tentar });
    setAvisos([]); setProcessando("Preparando as fotos");
    setFotos((p) => p.filter((x) => !lista.some((f) => f.id === x.id)));
    await Promise.all([memoria.current || carregaMemoria(), ...[0, 1, 2].map(async () => {
      while (fila.length) {
        const [i, f] = fila.shift();
        try {
          const pdf = f.file.type === "application/pdf";
          if (pdf && f.file.size > 5 * 1024 * 1024) { falha(f, "PDF acima de 5 MB."); continue; }
          const codigos = pdf ? [] : await import("./lib-leitor-camera.js").then((m) => m.lerImagem(f.file)).catch(() => []);
          prontas[i] = { f, envio: { mime: pdf ? "application/pdf" : "image/jpeg", codigos, imagem: await _rBase64(pdf ? f.file : await window.loteReduz(f.file, 2000)) } };
        } catch (e) { falha(f, e?.message || "Não foi possível abrir esta foto."); }
      }
    })]);
    const envia = async (g) => {
      const { data: r, error } = await dbReceiptRead({ tenantId: tid, imagens: g.map((x) => x.envio) });
      if (error?.status === 413 && g.length > 1) { const m = Math.ceil(g.length / 2); await envia(g.slice(0, m)); await envia(g.slice(m)); return; } // texto demais para uma resposta
      if (error) { g.forEach((x) => falha(x.f, error.message, error.status !== 413)); return; }
      r.semNota.forEach((i) => falha(g[i].f, "Não encontrei produtos nesta foto. Fotografe a nota inteira, de perto e com luz."));
      respostas.push(r);
    };
    const boas = prontas.filter(Boolean);
    setProcessando(`Lendo ${boas.length} foto(s)`);
    let grupo = [], peso = 0;
    for (const x of boas) {
      if (grupo.length === 10 || (grupo.length && peso + x.envio.imagem.length > 24e6)) { await envia(grupo); grupo = []; peso = 0; }
      grupo.push(x); peso += x.envio.imagem.length;
    }
    if (grupo.length) await envia(grupo);
    lista.forEach((f) => { if (!ruins.some((x) => x.id === f.id)) URL.revokeObjectURL(f.url); });
    junta(respostas);
    setFotos((p) => [...p, ...ruins]); setProcessando(null);
  };
  const junta = (respostas) => {
    const novos = respostas.flatMap((r) => r.repetidas.map((d) => `A nota ${d.numero || ""} de ${d.fornecedor || "fornecedor sem nome"} já teve entrada em ${_rDia(d.quando)}. Ela ficou de fora.`));
    const { notas: n, repetidas } = juntarNotas(atual.current, respostas.flatMap((r) => r.notas));
    if (repetidas) novos.push(`${repetidas} foto(s) repetida(s) da mesma folha ficaram de fora.`);
    setAvisos((a) => [...a, ...novos]);
    grava(n.map(prepara));
  };
  const novaFoto = (file) => ({ id: crypto.randomUUID(), file, nome: file.name, url: URL.createObjectURL(file) });
  const escolheu = (e) => {
    const lista = [...e.target.files].map(novaFoto);
    e.target.value = "";
    if (lista.length) processa(lista);
  };
  const troca = (f, file) => { tiraFoto(f); processa([novaFoto(file)]); };
  const vivas = useRef(fotos); vivas.current = fotos;
  useEffect(() => () => vivas.current.forEach((f) => URL.revokeObjectURL(f.url)), []);
  const fechar = () => (processando || confirmando ? window.showToast?.("Espere terminar de processar", { tone: "warn" }) : onClose());

  // ---------- conferência ----------
  const nota = notas[0];
  const muda = (i, troca) => grava(atual.current.map((n, j) => (j ? n : { ...n, itens: n.itens.map((l, k) => (k === i ? troca(l) : l)) })));
  const passa = () => grava(atual.current.slice(1));
  const confirmar = async () => {
    setConfirmando(true);
    try {
      const { data: n, error } = await dbReceiptConfirm(tid, nota.id,
        { chave: nota.chave, numero: nota.numero, cnpj: nota.cnpj, fornecedor: nota.nome, emissao: nota.emissao, total: nota.total, fornecedor_chave: chaveFornecedor(nota) },
        nota.itens.map((l) => ({
          descricao: l.d, chave: norm(l.d), unidade: l.un, qtd_nota: l.q, qtd_caneta: l.c || null, valor_nota: l.vt,
          // "un" com conversão quebrada (chegou incompleto) não serve de regra para a próxima.
          fator: l.pergunta && !Number.isInteger(_rNum(l.fator)) && insumos.find((x) => x.id === l.itemId)?.unit.startsWith("un") ? null : _rNum(l.fator),
          stock_item_id: l.ok === "sim" ? l.itemId : null, qty: l.ok === "sim" ? _rNum(l.qtd) : null, unit_cost: _rNum(l.custo),
        })));
      if (error) { window.showToast?.(`Nada entrou no estoque: ${error.message}`, { tone: "crit", ttl: 8000 }); return; }
      memoria.current = null; // a próxima foto já usa o que acabou de ser confirmado
      passa(); setAvisos([]);
      window.showToast?.(n ? `${n} item(ns) entraram no estoque` : "Esta nota já tinha entrado", { tone: "ok" });
      await onDone?.();
      if (!atual.current.length && !fotos.length) onClose();
    } finally { setConfirmando(false); }
  };

  if (camera) {
    return <RecebCamera onClose={() => (notas.length || fotos.length ? setCamera(false) : onClose())} onFinalizar={(l) => { setCamera(false); processa(l); }} />;
  }
  const enviar = (texto, primario) => (mobile ? (
    <button type="button" className="btn" data-variant={primario ? "primary" : undefined} onClick={() => setCamera(true)} style={{ height: primario ? 48 : undefined, justifyContent: "center" }}><I.Camera size={16} /> {texto}</button>
  ) : (
    <label className="btn" data-variant={primario ? "primary" : undefined} style={{ height: primario ? 48 : undefined, justifyContent: "center", cursor: "pointer", position: "relative" }}>
      <I.Camera size={16} /> {texto}
      <input type="file" multiple accept={RECEB_TIPOS} onChange={escolheu} aria-label={texto} style={{ position: "absolute", inset: 0, width: "100%", opacity: 0, cursor: "pointer" }} />
    </label>
  ));
  const quadro = { fontSize: 13, padding: "10px 14px", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 10 };
  const recados = avisos.map((a, i) => <div key={i} role="status" style={quadro}>{a}</div>);

  if (processando) {
    return (
      <Modal title="Processando" subtitle="Não feche esta tela." onClose={fechar} width={640}>
        <div role="status" style={{ display: "grid", justifyItems: "center", gap: 14, padding: "48px 0", textAlign: "center" }}>
          <strong style={{ fontSize: 17, color: "var(--fg-0)" }}>{processando}…</strong>
          <progress aria-label={processando} style={{ width: "min(320px, 100%)", height: 10, accentColor: "var(--accent)" }} />
        </div>
      </Modal>
    );
  }

  if (fotos.length || !nota) {
    const seguir = () => fotos.forEach(tiraFoto), tentar = fotos.filter((f) => f.tentar);
    return (
      <Modal title={fotos.length ? "Reenvie as fotos abaixo" : "Receber por foto"} onClose={fechar} width={640}
        subtitle={fotos.length ? `${fotos.length} foto(s) não deu para ler. ${notas.length ? `${notas.length} nota(s) já lida(s).` : ""}` : "Fotografe a nota fiscal ou a notinha. Você confere cada item antes de entrar no estoque."}
        footer={<>
          <button className="btn" onClick={fechar}>Fechar</button>
          {fotos.length > 0 && nota && <button className="btn" onClick={seguir}>Continuar sem elas</button>}
          {tentar.length > 0 && <CkBusyButton variant="primary" busyLabel="Processando…" onClick={() => processa(tentar)}>Tentar de novo</CkBusyButton>}
        </>}>
        <div style={{ display: "grid", gap: 14 }}>
          {recados}
          {!fotos.length && enviar(mobile ? "Tirar fotos" : "Escolher fotos ou PDFs", true)}
          {!fotos.length && <span style={{ fontSize: 12.5, color: "var(--fg-3)" }}>Pode mandar várias notas de uma vez. Uma folha por foto, inteira e com luz.</span>}
          {fotos.length > 0 && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(130px, 1fr))", gap: 12 }}>
              {fotos.map((f) => (
                <div key={f.id} style={{ display: "flex", flexDirection: "column", gap: 8, padding: 10, border: "1px solid var(--crit)", borderRadius: 12, fontSize: 12.5, minWidth: 0 }}>
                  <a href={f.url} target="_blank" rel="noreferrer" title="Abrir a foto" style={{ display: "grid", placeItems: "center", height: 150, borderRadius: 8, overflow: "hidden", background: "var(--bg-2)", color: "var(--fg-2)", fontWeight: 600 }}>
                    {f.file.type === "application/pdf" ? "PDF" : <img src={f.url} alt={f.nome} style={{ width: "100%", height: 150, objectFit: "cover" }} />}
                  </a>
                  <span role="alert" style={{ flex: 1, color: "var(--crit)" }}>{f.erro}</span>
                  {!f.tentar && (
                    <label className="btn" data-variant="primary" data-size="sm" style={{ justifyContent: "center", position: "relative", cursor: "pointer" }}>
                      {mobile ? "Tirar outra" : "Reenviar foto"}
                      <input type="file" accept={mobile ? "image/*" : RECEB_TIPOS} capture={mobile ? "environment" : undefined} aria-label={`Reenviar ${f.nome}`} onChange={(e) => e.target.files[0] && troca(f, e.target.files[0])} style={{ position: "absolute", inset: 0, width: "100%", opacity: 0, cursor: "pointer" }} />
                    </label>
                  )}
                  <button type="button" className="btn" data-variant="ghost" data-size="sm" style={{ justifyContent: "center" }} onClick={() => tiraFoto(f)}>Dispensar</button>
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>
    );
  }

  const faltam = nota.itens.filter((l) => !l.ok).length, entram = nota.itens.filter((l) => l.ok === "sim").length;
  const soma = nota.itens.reduce((s, l) => s + (l.vt || 0), 0), somaErrada = nota.total && Math.abs(soma - nota.total) > Math.max(0.05, nota.total * 0.01);
  const p = nota.parecida;
  return (
    <Modal title="Conferir a mercadoria" onClose={fechar} width={860}
      subtitle={[nota.nome || "Fornecedor não lido", nota.numero && `nota ${nota.numero}`, nota.emissao && _rDia(nota.emissao), nota.total && _rBRL(nota.total), notas.length > 1 && `${notas.length} notas para conferir`].filter(Boolean).join(" · ")}
      footer={<>
        <button className="btn" data-variant="ghost" disabled={confirmando} style={{ marginRight: "auto" }}
          onClick={() => (descarta === nota.id ? passa() : setDescarta(nota.id))}>{descarta === nota.id ? "Descartar mesmo?" : "Descartar nota"}</button>
        <CkBusyButton variant="primary" onClick={confirmar} disabled={faltam > 0 || !entram} busyLabel="Dando entrada…">
          {faltam ? `Falta conferir ${faltam}` : entram ? `Dar entrada em ${entram}` : "Nada para dar entrada"}
        </CkBusyButton>
      </>}>
      <div key={nota.id} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 12 }}>
        {recados}
        {p && <div role="alert" style={quadro}>{p.compras
          ? <>A nota {p.numero}{p.fornecedor ? ` de ${p.fornecedor}` : ""} já foi recebida em Compras em {_rDia(p.quando)}. Se for a mesma, descarte: o estoque ficaria dobrado.</>
          : <>Outra nota de {p.fornecedor} com o mesmo valor entrou em {_rDia(p.quando)}. Se for a mesma, descarte: o estoque ficaria dobrado.</>}</div>}
        {somaErrada && <div style={quadro}>Os itens lidos somam {_rBRL(soma)} e a nota diz {_rBRL(nota.total)}. Veja se faltou item ou se algum valor foi lido errado.</div>}
        {nota.itens.map((l, i) => {
          const it = insumos.find((x) => x.id === l.itemId), un = it?.unit || "un", qtd = _rNum(l.qtd), fator = _rNum(l.fator), custo = _rNum(l.custo);
          const escrito = l.c ?? l.q, esperado = escrito && fator ? escrito * fator : null;
          const alertas = [
            contaNaoFecha(l) && "A conta desta linha não fecha: quantidade × unitário não dá o total.",
            l.c === 0 && !qtd && !l.pergunta && "Tem anotação à caneta que não deu para ler. Digite a quantidade recebida.",
            canetaLonge(l) && "O peso à caneta está longe do peso da nota. Confira no papel.",
            esperado && qtd && Math.abs(qtd - esperado) > esperado * 0.001 && `${l.c ? "A caneta diz" : "A nota diz"} ${_rTxt(esperado)} ${un}. Vai entrar ${_rTxt(qtd)}.`,
            it?.cost > 0 && custo && (custo > it.cost * 2 || custo < it.cost / 2) && `Custo muito diferente do atual (${_rBRL(it.cost)}). Confira a conversão.`,
          ].filter(Boolean);
          const campo = (k) => ({ className: "input tnum", inputMode: "decimal", disabled: confirmando, value: l[k], style: { width: "100%" } });
          const Picker = mobile ? window.MStockPicker : window.StockItemPicker;
          const parecidos = l.ok ? [] : candidatos(l.d, insumos).map((c) => c.insumo);
          if (l.ok) {
            return (
              <div key={i} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", border: "1px solid var(--line)", borderRadius: 12, fontSize: 13 }}>
                <CkPill tone={l.ok === "sim" ? "ok" : "neutral"}>{l.ok === "sim" ? "Bateu" : "Não entra"}</CkPill>
                <span style={{ flex: 1, minWidth: 0 }}>
                  {l.ok === "sim" ? <><strong>{it?.name}</strong> <span className="tnum">+{l.qtd} {un}</span></> : l.d}
                </span>
                <button className="btn" data-variant="ghost" data-size="sm" disabled={confirmando} onClick={() => muda(i, (x) => ({ ...x, ok: null }))}>Mudar</button>
              </div>
            );
          }
          return (
            <section key={i} aria-label={l.d} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 10, padding: "14px 16px", border: `1px solid ${alertas.length ? "var(--warn-line)" : "var(--line)"}`, borderRadius: 12 }}>
              <div>
                <strong style={{ fontSize: 14.5, color: "var(--fg-0)", overflowWrap: "anywhere" }}>{l.d}</strong>
                <div className="tnum" style={{ fontSize: 12.5, color: "var(--fg-3)", marginTop: 2 }}>
                  Na nota: {l.q ? `${_rTxt(l.q)} ${l.un || ""}` : "quantidade não lida"}{l.c ? <strong style={{ color: "var(--accent-bright)" }}> · À caneta: {_rTxt(l.c)} {l.un}</strong> : null} · {l.vt ? _rBRL(l.vt) : l.vu ? `${_rBRL(l.vu)} cada` : "sem valor"}{l.e ? ` · embalagem ${l.e}` : ""}{l.pl ? ` · peso ${_rTxt(l.pl)} kg` : ""}
                </div>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 6 }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12.5, fontWeight: 500, color: "var(--fg-2)" }}>
                  Insumo no estoque
                  {it && l.origem && <CkPill tone={l.origem === "memoria" ? "ok" : "warn"}>{l.origem === "memoria" ? "Já conferido antes" : "Sugestão"}</CkPill>}
                </div>
                <Picker items={[...parecidos, ...insumos.filter((x) => !parecidos.includes(x))]} value={l.itemId || ""} placeholder="Escolha o insumo…"
                  onChange={(id) => muda(i, (x) => ({ ...recebCalcula(x, fatorPadrao(x, insumos.find((y) => y.id === id))), itemId: id, origem: null }))} />
                {novo === `${nota.id}:${i}` ? (
                  <RecebNovoInsumo l={l} insumos={insumos} categorias={categorias} tid={tid} onClose={() => setNovo(null)}
                    onCriado={(s) => { onCreated?.(s); muda(i, (x) => ({ ...recebCalcula(x, fatorPadrao(x, s)), itemId: s.id, origem: null })); setNovo(null); }} />
                ) : (
                  <button type="button" className="btn" data-variant="ghost" data-size="sm" disabled={confirmando} style={{ justifySelf: "start" }} onClick={() => setNovo(`${nota.id}:${i}`)}>
                    <I.Plus size={13} /> Não existe? Criar insumo novo
                  </button>
                )}
              </div>
              {it && l.pergunta && (
                <div style={{ display: "grid", gap: 10, padding: 12, background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 10 }}>
                  <strong style={{ fontSize: 13 }}>Não deu para ter certeza da quantidade. Conte e responda:</strong>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
                    <FormRow label={`Quantos ${un} chegaram ao todo?`}><input {...campo("qtd")} onChange={(e) => muda(i, (x) => recebResponde(x, { qtd: e.target.value }))} /></FormRow>
                    <FormRow label="Valor total deste item na nota (R$)" hint={_rNum(l.tot) ? null : "Vazio mantém o custo atual"}><input {...campo("tot")} onChange={(e) => muda(i, (x) => recebResponde(x, { tot: e.target.value }))} /></FormRow>
                  </div>
                  {custo && <span className="tnum" style={{ fontSize: 13, fontWeight: 600 }}>Custo: {_rBRL(custo)} por {un}</span>}
                </div>
              )}
              {it && !l.pergunta && (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 10 }}>
                  {norm(l.un) !== norm(un) && <FormRow label={`1 ${l.un || "un"} da nota = quantos ${un}?`}><input {...campo("fator")} onChange={(e) => muda(i, (x) => ({ ...recebCalcula(x, _rNum(e.target.value)), fator: e.target.value, pergunta: false }))} /></FormRow>}
                  <FormRow label={`Recebido (${un})`}><input {...campo("qtd")} onChange={(e) => muda(i, (x) => ({ ...x, qtd: e.target.value }))} /></FormRow>
                  <FormRow label={`Custo por ${un}`} hint={custo ? null : "Vazio mantém o atual"}><input {...campo("custo")} onChange={(e) => muda(i, (x) => ({ ...x, custo: e.target.value }))} /></FormRow>
                </div>
              )}
              {alertas.map((a) => <div key={a} style={{ fontSize: 13, fontWeight: 600, color: "var(--warn)" }}>{a}</div>)}
              <div style={{ display: "flex", gap: 8 }}>
                <button className="btn" data-variant="primary" disabled={!it || !qtd || confirmando} style={{ flex: 1, justifyContent: "center", height: 42 }} onClick={() => muda(i, (x) => ({ ...x, ok: "sim" }))}>Bateu</button>
                <button className="btn" disabled={confirmando} style={{ flex: 1, justifyContent: "center", height: 42 }} onClick={() => muda(i, (x) => ({ ...x, ok: "nao" }))}>Não entra</button>
              </div>
            </section>
          );
        })}
        {!confirmando && enviar(mobile ? "Tirar mais fotos" : "Adicionar outra foto")}
      </div>
    </Modal>
  );
}

window.StockReceiptModal = StockReceiptModal;
