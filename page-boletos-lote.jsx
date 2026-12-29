// page-boletos-lote.jsx — Boletos em lote: bipa ou fotografa tudo, a IA junta as notas aos boletos, a pessoa confere.
//
// 1. Ler       → leitor USB (digita como teclado), câmera do celular ou várias fotos/PDFs, em qualquer ordem.
//                Na foto, o código de barras é decodificado aqui e a IA lê o resto (CNPJ, nº do documento…).
//                Depois das fotos vem o resultado: tudo certo, ou quais fotos reenviar (com a miniatura).
// 2. Conferir  → grupos nota + boletos (parcelas); dá para trocar o boleto de nota.
// 3. Cadastrar → mesmo fluxo dos outros envios (fornecedor novo segue para aprovação).
// Regras de leitura em supabase/functions/bill-batch/lote.js; a IA roda na edge fn bill-batch.
// O lote fica salvo no aparelho até ser cadastrado. Usado no desktop e no celular (window.BoletoLoteModal).

import { lerCodigo, refazer, mesmaLeitura, outroRecebedor } from "./supabase/functions/bill-batch/lote.js";

const LOTE_MAX = 100;
const LOTE_TIPOS = "image/jpeg,image/png,image/webp,application/pdf";
const LOTE_CONF = { alta: { label: "Certeza alta", tone: "ok" }, media: { label: "Confira", tone: "warn" }, baixa: { label: "Confira com atenção", tone: "crit" } };
const _loteMes = (m) => `${m.slice(5)}/${m.slice(0, 4)}`;
const _loteNum = (v) => { const n = Number(String(v || "").replace(/\./g, "").replace(",", ".")); return n > 0 ? n : null; };

// Foto menor para subir rápido no 4G; o código de barras é lido antes, na original.
async function loteReduz(file, max = 2200) {
  const img = await createImageBitmap(file, { imageOrientation: "from-image" });
  const k = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement("canvas");
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  img.close();
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("Foto inválida"))), "image/jpeg", 0.85));
}

let _loteAudio = null;
function loteBipe(ok) {
  try {
    _loteAudio = _loteAudio || new (window.AudioContext || window.webkitAudioContext)();
    const o = _loteAudio.createOscillator(), g = _loteAudio.createGain(), t = _loteAudio.currentTime;
    o.frequency.value = ok ? 1200 : 220; g.gain.value = 0.08;
    o.connect(g).connect(_loteAudio.destination); o.start(t); o.stop(t + (ok ? 0.08 : 0.35));
  } catch { /* sem áudio */ }
  if (!ok) navigator.vibrate?.(200); else navigator.vibrate?.(40);
}

function LoteCamera({ onCode, onClose }) {
  const video = useRef(null), cb = useRef(onCode);
  cb.current = onCode;
  const [erro, setErro] = useState(null), [pronta, setPronta] = useState(false);
  useEffect(() => {
    let stop = null, saiu = false;
    import("./lib-leitor-camera.js").then((m) => m.abrirCamera(video.current, (c) => cb.current(c)))
      .then((s) => { if (saiu) s(); else { stop = s; setPronta(true); } })
      .catch((e) => { if (!saiu) setErro(e?.name === "NotAllowedError" ? "Libere o acesso à câmera nas permissões do navegador." : "Não foi possível abrir a câmera."); });
    return () => { saiu = true; stop?.(); };
  }, []);
  return (
    <div style={{ display: "grid", gap: 8 }}>
      {erro ? <span role="alert" style={{ fontSize: 13, color: "var(--crit)" }}>{erro}</span> : (
        <div style={{ position: "relative", borderRadius: 12, overflow: "hidden", background: "#000" }}>
          <video ref={video} playsInline muted style={{ display: "block", width: "100%", height: 220, objectFit: "cover" }} />
          <span style={{ position: "absolute", left: 0, right: 0, bottom: 8, textAlign: "center", fontSize: 12.5, color: "#fff", textShadow: "0 1px 3px #000" }}>
            {pronta ? "Aproxime até o código ocupar a largura da tela" : "Abrindo a câmera…"}
          </span>
        </div>
      )}
      <button className="btn" onClick={onClose} style={{ justifyContent: "center" }}>Fechar câmera</button>
    </div>
  );
}

function BoletoLoteModal({ data, mobile, onClose }) {
  const { _bolBRL, _bolDate, _bolCnpj } = window;
  const guarda = `ck_bol_lote_${data.tid}`;
  const [leituras, setLeituras] = useState(() => {
    try { return JSON.parse(localStorage.getItem(guarda) || "[]").map((c) => ({ ...refazer(c), ordem: c.ordem })).filter((l) => !l.erro); } catch { return []; }
  });
  const atual = useRef(leituras); // a câmera e o leitor podem mandar dois códigos antes do próximo render
  const [msg, setMsg] = useState(null); // { ok, texto }
  const [camera, setCamera] = useState(false);
  const [ia, setIa] = useState(null);           // resposta do classify
  const [destino, setDestino] = useState({});   // código do boleto → chave da nota | null
  const [nomes, setNomes] = useState({});       // chave da nota ou do boleto sem nota → nome digitado
  const [cats, setCats] = useState({});
  const [extra, setExtra] = useState({});       // código do boleto → { vencimento, valor } quando o código não traz
  const [fornecedores, setFornecedores] = useState([]);
  const [fotos, setFotos] = useState([]);       // em leitura ou com erro: { id, nome, file, url, ordem, erro, tentar }
  const [processando, setProcessando] = useState(null); // { texto, feitas, total }: toma a tela inteira
  const [resultado, setResultado] = useState(false);    // depois das fotos: "tudo certo" ou "reenvie estas"
  const ordem = useRef(Date.now());             // posição na pilha: as fotos terminam de ler fora de ordem
  const campo = useRef(null), timer = useRef(null), inicio = useRef(0);

  const grava = (l) => {
    atual.current = l; setLeituras(l);
    try { l.length ? localStorage.setItem(guarda, JSON.stringify(l)) : localStorage.removeItem(guarda); } catch { /* sem espaço: segue só na tela */ }
  };
  // Acrescenta uma leitura; o mesmo papel bipado e fotografado vira um só, com os dados dos dois.
  const junta = (l) => {
    const i = atual.current.findIndex((x) => mesmaLeitura(x, l));
    if (i < 0) { grava([...atual.current, l].sort((a, b) => a.ordem - b.ordem)); return true; }
    const x = atual.current[i];
    if (!l.foto || x.foto) return false;
    grava(atual.current.map((y, j) => (j === i ? { ...l, ...x, ...(x.chave.startsWith("nf:") ? { chave: l.chave } : {}) } : y)));
    return true;
  };
  const bipar = (bruto, daCamera) => {
    const l = { ...lerCodigo(bruto), ordem: ++ordem.current }, ja = !l.erro && atual.current.some((x) => mesmaLeitura(x, l));
    if (ja && daCamera) return; // a câmera continua vendo o mesmo papel
    const erro = l.erro || (ja && "Este código já está no lote.") || (atual.current.length >= LOTE_MAX && `O lote aceita até ${LOTE_MAX} papéis. Cadastre este antes de continuar.`);
    loteBipe(!erro);
    if (erro) { setMsg({ ok: false, texto: erro }); return; }
    junta(l);
    setMsg({ ok: true, texto: l.tipo === "nota" ? `Nota ${l.numero} lida` : `Boleto de ${_bolBRL(l.valor)} lido` });
  };
  // O leitor USB digita tudo de uma vez e costuma mandar Enter; se não mandar, o próprio ritmo indica o fim.
  const enviaCampo = () => { clearTimeout(timer.current); const v = campo.current.value; campo.current.value = ""; if (v.trim()) bipar(v); };
  const digitou = () => {
    clearTimeout(timer.current);
    const v = campo.current.value;
    if (v.length <= 1) inicio.current = Date.now();
    if (v.length === 44 && Date.now() - inicio.current < 1500) timer.current = setTimeout(enviaCampo, 200);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  // ---------- fotos ----------
  const tiraFoto = (f) => { URL.revokeObjectURL(f.url); setFotos((p) => p.filter((x) => x.id !== f.id)); };
  const lerUmaFoto = async (f) => {
    let path = null;
    const marca = (erro, tentar) => setFotos((p) => p.map((x) => (x.id === f.id ? { ...x, erro, tentar } : x)));
    // tentar = o problema não é a foto (internet, servidor): dá para repetir com o mesmo arquivo.
    const falha = (erro, tentar) => { if (path) dbBillPhotosRemove([path]); marca(erro, tentar); };
    try {
      const pdf = f.file.type === "application/pdf";
      if (pdf && f.file.size > 10 * 1024 * 1024) return falha("PDF acima de 10 MB.");
      const codigos = pdf ? [] : await import("./lib-leitor-camera.js").then((m) => m.lerImagem(f.file)).catch(() => []);
      const up = await dbBillPhotoUpload(data.tid, pdf ? f.file : await loteReduz(f.file), pdf ? "application/pdf" : "image/jpeg");
      if (up.error) return falha(`Não foi possível enviar: ${up.error.message}`, true);
      path = up.data;
      const { data: r, error } = await dbBillBatch("read", { tenantId: data.tid, path, mime: pdf ? "application/pdf" : "image/jpeg", codigos });
      if (error) return falha(error.message, true);
      if (!r.leituras.length) return falha(r.falhas ? "Não deu para ler o código. Fotografe mais de perto e com luz." : "Não encontrei boleto nem nota nesta foto.");
      if (atual.current.length + r.leituras.length > LOTE_MAX) return falha(`O lote aceita até ${LOTE_MAX} papéis. Cadastre este antes de continuar.`, true);
      const novas = r.leituras.filter((l, i) => junta({ ...l, ordem: f.ordem + i / 100 })).length;
      if (!atual.current.some((l) => l.tipo === "boleto" && l.foto === path)) dbBillPhotosRemove([path]); // só a foto do boleto fica guardada
      if (r.falhas) return marca(`Li ${r.leituras.length} papel(éis) desta foto, mas faltou ${r.falhas}. Fotografe só o que faltou.`);
      tiraFoto(f);
      if (!novas) setMsg({ ok: false, texto: `${f.nome}: este papel já estava no lote.` });
    } catch (e) { falha(e?.message || "Não foi possível abrir esta foto."); }
  };
  const escolheuFotos = async (e) => {
    const lista = [...e.target.files].map((file) => ({ id: ++ordem.current, ordem: ordem.current, file, nome: file.name, url: URL.createObjectURL(file) }));
    e.target.value = "";
    if (!lista.length) return;
    let feitas = 0;
    const avanca = () => setProcessando({ texto: "Lendo as fotos", feitas, total: lista.length });
    setMsg(null); setCamera(false); setFotos((p) => [...p, ...lista]); avanca();
    // Três por vez: rápido sem travar o celular.
    const fila = [...lista];
    await Promise.all([0, 1, 2].map(async () => { while (fila.length) { await lerUmaFoto(fila.shift()); feitas++; avanca(); } }));
    setProcessando(null); setResultado(true);
  };
  // Lê de novo só uma foto, no próprio cartão: com outro arquivo ou com o mesmo.
  const repete = (f, file) => {
    const n = { ...f, erro: null, ...(file ? { file, nome: file.name, url: URL.createObjectURL(file) } : {}) };
    if (file) URL.revokeObjectURL(f.url);
    setMsg(null); setFotos((p) => p.map((x) => (x.id === f.id ? n : x)));
    return lerUmaFoto(n);
  };
  const vivas = useRef(fotos); vivas.current = fotos;
  useEffect(() => () => vivas.current.forEach((f) => URL.revokeObjectURL(f.url)), []);
  const ruins = fotos.filter((f) => f.erro).length, lendo = fotos.length - ruins;
  const fechar = () => (lendo || processando ? window.showToast?.("Espere terminar de processar", { tone: "warn" }) : onClose());
  const tirar = (l) => {
    grava(atual.current.filter((x) => x.chave !== l.chave)); setMsg(null); campo.current?.focus({ preventScroll: true });
    if (l.tipo === "boleto" && l.foto && !atual.current.some((x) => x.tipo === "boleto" && x.foto === l.foto)) dbBillPhotosRemove([l.foto]);
  };

  const notas = leituras.filter((l) => l.tipo === "nota"), boletos = leituras.filter((l) => l.tipo === "boleto");

  const classificar = async () => {
    fotos.forEach(tiraFoto); // seguiu sem as que falharam
    setProcessando({ texto: "Juntando as notas aos boletos" });
    try { await juntarNotas(); } finally { setProcessando(null); }
  };
  const juntarNotas = async () => {
    const [{ data: r, error }, f] = await Promise.all([dbBillBatch("classify", { tenantId: data.tid, leituras: atual.current }), dbListSuppliers(data.tid)]);
    if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 6000 }); return; }
    if (r.duplicados.length) {
      grava(atual.current.filter((l) => !r.duplicados.includes(l.chave)));
      window.showToast?.(`${r.duplicados.length} boleto(s) já enviado(s) antes saíram do lote`, { tone: "warn", ttl: 6000 });
    }
    setFornecedores((f?.data || []).filter((s) => !String(s.cnpj || "").replace(/\D/g, "")));
    setDestino(Object.fromEntries(r.grupos.flatMap((g) => g.boletos.map((b) => [b, g.nota]))));
    setCamera(false); setResultado(false);
    if (boletos.length > r.duplicados.length) setIa(r);
  };

  // ---------- grupos da conferência ----------
  const infoIA = (chave) => ia?.grupos.find((g) => (g.nota || g.boletos[0]) === chave);
  // Sem vencimento/valor no código: vale o digitado; antes disso, o que a IA leu na foto.
  const venc = (b) => b.vencimento || (extra[b.chave]?.vencimento ?? b.sugestao?.vencimento) || "";
  const valorTxt = (b) => extra[b.chave]?.valor ?? (b.sugestao?.valor ? String(b.sugestao.valor).replace(".", ",") : "");
  const valor = (b) => b.valor || _loteNum(valorTxt(b));
  const nomeDe = (g) => nomes[g.id] ?? (g.nota ? g.nota.nome : g.boletos[0].nome) ?? "";
  const grupos = !ia ? [] : [
    ...notas.map((n) => ({ id: n.chave, nota: n, boletos: boletos.filter((b) => destino[b.chave] === n.chave), forn: ia.fornecedores[n.doc] })),
    ...boletos.filter((b) => !destino[b.chave]).map((b) => ({ id: b.chave, nota: null, boletos: [b], forn: ia.fornecedores[b.cnpj] || (!b.cnpj && ia.contas[b.chave]) || null })),
  ].map((g) => {
    const antes = infoIA(g.id), mexido = !antes || antes.boletos.length !== g.boletos.length || g.boletos.some((b) => !antes.boletos.includes(b.chave));
    const contas = (g.nota && g.forn && ia.contasDoFornecedor[g.forn.id]) || [];
    return {
      ...g, boletos: [...g.boletos].sort((a, b) => venc(a).localeCompare(venc(b))), info: mexido ? null : antes,
      contaNova: contas.length > 0 && g.boletos.some((b) => b.conta && !contas.includes(b.conta)),
      outro: g.boletos.find((b) => outroRecebedor(b, g.nota)),
      falta: g.boletos.length > 0 && ((!g.forn && !nomeDe(g).trim()) || g.boletos.some((b) => !venc(b) || !valor(b))),
    };
  });
  const comBoleto = grupos.filter((g) => g.boletos.length), faltando = comBoleto.filter((g) => g.falta).length;
  const total = boletos.reduce((s, b) => s + (valor(b) || 0), 0);

  const cadastrar = async () => {
    const { data: r, error } = await dbBillBatch("save", {
      tenantId: data.tid,
      grupos: comBoleto.map((g) => {
        const nome = nomeDe(g).trim(), existente = nome && fornecedores.find((s) => s.name.toLowerCase() === nome.toLowerCase());
        return {
          nota: g.nota, subcategory_id: cats[g.id] || null,
          fornecedor: g.forn ? null : { id: existente?.id || null, nome },
          boletos: g.boletos.map((b) => ({ leitura: b, vencimento: venc(b), valor: valor(b), sugestao: ia.sugestoes?.[b.chave] })),
        };
      }),
    });
    if (error) { window.showToast?.(`Erro ao cadastrar: ${error.message}. O lote continua aqui; boleto já gravado não entra de novo.`, { tone: "crit", ttl: 8000 }); return; }
    const conta = (...st) => r.resultados.filter((x) => st.includes(x.status)).length;
    const erros = r.resultados.filter((x) => x.status === "erro");
    const partes = [[conta("ready"), "no contas a pagar"], [conta("awaiting_supplier"), "aguardando aprovar fornecedor"], [conta("needs_review", "uploaded"), "para revisar"], [conta("duplicado", "rejected"), "repetido(s)"], [erros.length, "com erro"]];
    window.showToast?.(partes.filter(([n]) => n).map(([n, t]) => `${n} ${t}`).join(" · "), { tone: erros.length ? "warn" : "ok", ttl: 8000 });
    await data.reload();
    if (!erros.length) { grava([]); onClose(); return; }
    const ficam = new Set(erros.flatMap((x) => [x.codigo, destino[x.codigo]]));
    grava(atual.current.filter((l) => ficam.has(l.chave)));
    setIa(null); setMsg({ ok: false, texto: erros[0].motivo });
  };

  const linha = { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px 12px", padding: "9px 0", borderTop: "1px solid var(--line-soft)", fontSize: 13 };
  const titulo = (l) => (l.tipo === "nota" ? `Nota ${l.numero}` : _bolBRL(valor(l)));
  const detalhe = (l) => (l.tipo === "nota" ? `emitida em ${_loteMes(l.mes)}` : l.consumo ? "conta de consumo" : venc(l) ? `vence ${_bolDate(venc(l))}` : "sem vencimento no código");

  if (processando) {
    const { texto, feitas, total: n } = processando;
    return (
      <Modal title="Processando" subtitle="Não feche esta tela." onClose={fechar} width={640}>
        <div role="status" style={{ display: "grid", justifyItems: "center", gap: 14, padding: "48px 0", textAlign: "center" }}>
          <strong style={{ fontSize: 17, color: "var(--fg-0)" }}>{texto}…</strong>
          <progress value={n ? feitas : undefined} max={n || undefined} aria-label={texto} style={{ width: "min(320px, 100%)", height: 10, accentColor: "var(--accent)" }} />
          {n && <span className="tnum" style={{ fontSize: 13.5, color: "var(--fg-2)" }}>{feitas} de {n} foto(s)</span>}
        </div>
      </Modal>
    );
  }

  const seguir = (
    <CkBusyButton variant="primary" onClick={classificar} disabled={!boletos.length || lendo > 0} busyLabel="Juntando notas e boletos…">
      {lendo ? "Processando…" : ruins ? `Continuar sem ${ruins} foto(s)` : "Juntar e conferir"}
    </CkBusyButton>
  );
  const reenviar = fotos.length > 0 && (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 12 }}>
      {fotos.map((f) => (
        <div key={f.id} style={{ display: "flex", flexDirection: "column", gap: 8, padding: 10, border: `1px solid ${f.erro ? "var(--crit)" : "var(--line)"}`, borderRadius: 12, fontSize: 12.5 }}>
          <a href={f.url} target="_blank" rel="noreferrer" title="Abrir a foto" style={{ display: "grid", placeItems: "center", height: 150, borderRadius: 8, overflow: "hidden", background: "var(--bg-2)", color: "var(--fg-2)", fontWeight: 600 }}>
            {f.file.type === "application/pdf" ? "PDF" : <img src={f.url} alt={f.nome} style={{ width: "100%", height: 150, objectFit: "cover" }} />}
          </a>
          <span style={{ color: "var(--fg-3)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.nome}</span>
          <span role={f.erro ? "alert" : "status"} style={{ flex: 1, color: f.erro ? "var(--crit)" : "var(--fg-2)" }}>{f.erro || "Processando…"}</span>
          {f.erro && <>
            {f.tentar ? <CkBusyButton variant="primary" size="sm" busyLabel="Processando…" onClick={() => repete(f)}>Tentar de novo</CkBusyButton> : (
              <label className="btn" data-variant="primary" data-size="sm" style={{ justifyContent: "center", position: "relative", cursor: "pointer" }}>
                Reenviar foto
                <input type="file" accept={LOTE_TIPOS} aria-label={`Reenviar ${f.nome}`} onChange={(e) => e.target.files[0] && repete(f, e.target.files[0])} style={{ position: "absolute", inset: 0, opacity: 0, cursor: "pointer" }} />
              </label>
            )}
            <button type="button" className="btn" data-variant="ghost" data-size="sm" style={{ justifyContent: "center" }} onClick={() => tiraFoto(f)}>Dispensar</button>
          </>}
        </div>
      ))}
    </div>
  );

  if (!ia && resultado) {
    return (
      <Modal title={ruins ? "Reenvie as fotos abaixo" : lendo ? "Processando" : "Tudo certo"} onClose={fechar} width={640}
        subtitle={ruins ? `${ruins} foto(s) não deu para ler. O resto já está no lote.` : lendo ? "Lendo a foto reenviada." : "Todas as fotos foram lidas."}
        footer={<><button className="btn" onClick={() => setResultado(false)} disabled={lendo > 0}>Adicionar mais</button>{seguir}</>}>
        <div style={{ display: "grid", gap: 14 }}>
          <div role="status" className="tnum" style={{ padding: "12px 14px", borderRadius: 10, border: "1px solid var(--line)", fontSize: 14 }}>
            <strong>{notas.length} nota(s) e {boletos.length} boleto(s)</strong> no lote · {_bolBRL(total)}
            {!boletos.length && <span style={{ display: "block", marginTop: 4, color: "var(--warn)" }}>Falta pelo menos um boleto para continuar.</span>}
          </div>
          {msg && <div role="status" style={{ fontSize: 13.5, fontWeight: 600, color: "var(--warn)" }}>{msg.texto}</div>}
          {reenviar}
        </div>
      </Modal>
    );
  }

  if (!ia) {
    return (
      <Modal title="Boletos em lote" subtitle="Bipe ou fotografe os boletos e as notas fiscais. A IA junta cada nota aos boletos dela." onClose={fechar} width={640}
        footer={<>
          <button className="btn" onClick={fechar}>Fechar</button>
          {seguir}
        </>}>
        <div style={{ display: "grid", gap: 14 }}>
          {camera ? <LoteCamera onCode={(c) => bipar(c, true)} onClose={() => setCamera(false)} />
            : mobile && <button className="btn" data-variant="primary" onClick={() => setCamera(true)} style={{ height: 46, justifyContent: "center" }}><I.Camera size={17} /> Ler com a câmera</button>}
          <div>
            <label className="btn" style={{ height: 46, width: "100%", justifyContent: "center", cursor: "pointer", position: "relative" }}>
              <I.Plus size={16} /> Adicionar fotos ou PDFs
              <input type="file" multiple accept={LOTE_TIPOS} onChange={escolheuFotos} aria-label="Adicionar fotos ou PDFs"
                style={{ position: "absolute", inset: 0, opacity: 0, cursor: "pointer" }} />
            </label>
            <span style={{ display: "block", marginTop: 6, fontSize: 12, color: "var(--fg-3)" }}>Escolha várias de uma vez. Um papel por foto, inteiro e com luz.</span>
          </div>
          {reenviar}
          <FormRow label={mobile ? "Ou digite a linha digitável" : "Código de barras"} hint={mobile ? "Toque em concluir para adicionar" : "Deixe o cursor aqui e bipe um papel depois do outro. Também dá para digitar e apertar Enter."}>
            <input ref={campo} className="input tnum" autoFocus={!mobile} inputMode="numeric" enterKeyHint="done" autoComplete="off" onInput={digitou}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); enviaCampo(); } }} style={{ height: 46, fontSize: 15 }} />
          </FormRow>
          <div role="status" style={{ minHeight: 20, fontSize: 13.5, fontWeight: 600, color: msg?.ok ? "var(--ok)" : "var(--crit)" }}>{msg?.texto}</div>
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10, paddingBottom: 8, fontSize: 13, color: "var(--fg-2)" }}>
              <span className="tnum">{notas.length} nota(s) · {boletos.length} boleto(s)</span><span className="tnum" style={{ fontWeight: 600 }}>{_bolBRL(total)}</span>
            </div>
            {!leituras.length && <div style={{ ...linha, color: "var(--fg-3)" }}>Nenhum papel lido ainda.</div>}
            {[...leituras].reverse().map((l) => (
              <div key={l.chave} style={linha}>
                <CkPill tone={l.tipo === "nota" ? "info" : "accent"}>{l.tipo === "nota" ? "Nota" : "Boleto"}</CkPill>
                <span className="tnum" style={{ fontWeight: 600 }}>{titulo(l)}</span>
                <span className="tnum" style={{ flex: 1, color: "var(--fg-3)" }}>{detalhe(l)}</span>
                <button type="button" className="btn" data-variant="ghost" data-size="sm" aria-label={`Tirar ${titulo(l)} do lote`} title="Tirar do lote"
                  onClick={() => tirar(l)}><I.Trash size={14} /></button>
              </div>
            ))}
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Conferir o lote" subtitle={`${boletos.length} boleto(s) · ${_bolBRL(total)}. Compare com o papel antes de cadastrar.`} onClose={onClose} width={820}
      footer={<>
        <button className="btn" onClick={() => setIa(null)} style={{ marginRight: "auto" }}>Voltar</button>
        <CkBusyButton variant="primary" onClick={cadastrar} disabled={!boletos.length || faltando > 0} busyLabel="Cadastrando…">{faltando ? `Falta completar ${faltando}` : `Cadastrar ${boletos.length} boleto(s)`}</CkBusyButton>
      </>}>
      <datalist id="lote-fornecedores">{fornecedores.map((s) => <option key={s.id} value={s.name} />)}</datalist>
      <div style={{ display: "grid", gap: 12 }}>
        {ia.aviso && <div role="alert" style={{ fontSize: 13, padding: "10px 14px", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 10 }}>{ia.aviso}</div>}
        {grupos.map((g) => {
          const conf = g.info && g.nota && g.boletos.length > 0 && LOTE_CONF[g.info.confianca], iguais = g.boletos.every((b) => valor(b) === valor(g.boletos[0]));
          return (
            <section key={g.id} style={{ border: `1px solid ${g.falta || g.contaNova || g.outro ? "var(--warn-line)" : "var(--line)"}`, borderRadius: 12, padding: "14px 16px" }}>
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 10px" }}>
                <strong style={{ fontSize: 14.5, color: "var(--fg-0)" }}>{g.nota ? `Nota ${g.nota.numero}` : "Boleto sem nota"}{g.forn ? ` · ${g.forn.nome}` : ""}</strong>
                {conf && <CkPill tone={conf.tone}>{conf.label}</CkPill>}
                {g.boletos.length > 1 && <CkPill>{g.boletos.length} parcelas{iguais ? "" : " · valores diferentes"}</CkPill>}
              </div>
              <div className="tnum" style={{ fontSize: 12.5, color: "var(--fg-3)", margin: "3px 0 8px" }}>
                {[g.nota && `competência ${_loteMes(g.nota.mes)}`, g.nota?.doc && `CNPJ ${_bolCnpj(g.nota.doc)}`, !g.nota && !g.boletos[0].emissao && "competência pelo vencimento", !g.nota && g.boletos[0].cnpj && `CNPJ ${_bolCnpj(g.boletos[0].cnpj)}`, g.info?.motivo].filter(Boolean).join(" · ")}
              </div>
              {g.contaNova && <div style={{ fontSize: 13, color: "var(--warn)", fontWeight: 600, marginBottom: 8 }}>A conta que recebe é diferente dos boletos anteriores deste fornecedor. Vai para o Financeiro revisar.</div>}
              {g.outro && <div style={{ fontSize: 13, color: "var(--warn)", fontWeight: 600, marginBottom: 8 }}>Quem recebe o boleto ({g.outro.nome || _bolCnpj(g.outro.cnpj)}) não é quem emitiu a nota. Confira se estão juntos certo; se cadastrar assim, vai para o Financeiro revisar.</div>}
              {!g.boletos.length && <div style={linha}><span style={{ color: "var(--fg-3)" }}>Nenhum boleto nesta nota. Ela não será cadastrada.</span></div>}
              {g.boletos.map((b, i) => (
                <div key={b.chave} style={linha}>
                  {g.boletos.length > 1 && <span className="tnum" style={{ color: "var(--fg-3)" }}>{i + 1}/{g.boletos.length}</span>}
                  {b.valor ? <span className="tnum" style={{ fontWeight: 600, minWidth: 100 }}>{_bolBRL(b.valor)}</span>
                    : <input className="input tnum" inputMode="decimal" aria-label="Valor" placeholder="Valor" value={valorTxt(b)} onChange={(e) => setExtra((p) => ({ ...p, [b.chave]: { ...p[b.chave], valor: e.target.value } }))} style={{ width: 110 }} />}
                  {b.vencimento ? <span className="tnum" style={{ flex: 1, minWidth: 120 }}>vence {_bolDate(b.vencimento)}</span>
                    : <label style={{ flex: 1, minWidth: 200, display: "flex", alignItems: "center", gap: 6 }}>vence <input className="input" type="date" value={venc(b)} onChange={(e) => setExtra((p) => ({ ...p, [b.chave]: { ...p[b.chave], vencimento: e.target.value } }))} style={{ width: 150 }} /></label>}
                  {notas.length > 0 && (
                    <select className="input" aria-label="Nota deste boleto" value={destino[b.chave] || ""} onChange={(e) => setDestino((p) => ({ ...p, [b.chave]: e.target.value || null }))} style={{ width: 190, maxWidth: "100%" }}>
                      <option value="">Sem nota</option>
                      {notas.map((n) => <option key={n.chave} value={n.chave}>Nota {n.numero}{ia.fornecedores[n.doc] ? ` · ${ia.fornecedores[n.doc].nome}` : ""}</option>)}
                    </select>
                  )}
                </div>
              ))}
              {g.boletos.length > 0 && (!g.forn || (data.canFinance && !g.forn.categoria)) && (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12, paddingTop: 10 }}>
                  {!g.forn && (
                    <FormRow label="Fornecedor" hint={g.nota ? "Escolha um já cadastrado ou digite o nome. O CNPJ da nota fica salvo para as próximas." : g.boletos[0].cnpj ? "Confira o nome lido no boleto ou escolha um já cadastrado." : "Sem nota, o Financeiro confirma o CNPJ na revisão."}>
                      <input className="input" list="lote-fornecedores" value={nomeDe(g)} onChange={(e) => setNomes((p) => ({ ...p, [g.id]: e.target.value }))} />
                    </FormRow>
                  )}
                  {data.canFinance && !g.forn?.categoria && (
                    <FormRow label="Categoria da DRE" hint="Sem categoria, o boleto vai para Revisar">
                      <select className="input" value={cats[g.id] || ""} onChange={(e) => setCats((p) => ({ ...p, [g.id]: e.target.value }))}>
                        <option value="">Selecione…</option>
                        {data.subs.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                      </select>
                    </FormRow>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </Modal>
  );
}

window.BoletoLoteModal = BoletoLoteModal;
window.loteReduz = loteReduz;
