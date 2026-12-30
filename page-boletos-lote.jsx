// page-boletos-lote.jsx — Boletos em lote: fotografa tudo, a IA junta as notas aos boletos, a pessoa confere.
//
// 1. Ler       → no celular a câmera abre direto e tira quantas fotos precisar; no computador, escolhe arquivos.
//                A IA lê a foto inteira; o código de barras, quando aparece, só confere os números.
//                Depois das fotos vem o resultado: tudo certo, ou quais fotos reenviar (com a miniatura).
//                Boleto sem a linha digitável lida não entra: o lote só segue com outra foto ou dispensando esta.
//                Nota com a chave borrada também pede outra foto; se a nova também falhar, dá para usar sem a chave.
// 2. Conferir  → grupos nota + boletos (parcelas); dá para trocar o boleto de nota.
//                Data de mais de 2 meses, futura ou de nota sem a chave: a pessoa digita a data que está no papel.
// 3. Cadastrar → mesmo fluxo dos outros envios (fornecedor novo segue para aprovação).
// Regras de leitura em supabase/functions/bill-batch/lote.js; a IA roda na edge fn bill-batch.
// Nada fica salvo entre uma abertura e outra: cada lote começa vazio. Usado no desktop e no celular (window.BoletoLoteModal).

import { dataEstranha, mesmaLeitura, notaDoGrupo, outroRecebedor } from "./supabase/functions/bill-batch/lote.js";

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

function BoletoLoteModal({ data, mobile, onClose }) {
  const { _bolBRL, _bolDate, _bolCnpj } = window;
  const [leituras, setLeituras] = useState([]);
  const atual = useRef(leituras); // três fotos terminam de ler ao mesmo tempo
  const [msg, setMsg] = useState(null);
  const [camera, setCamera] = useState(!!mobile); // no celular abre direto
  const [ia, setIa] = useState(null);           // resposta do classify
  const [destino, setDestino] = useState({});   // código do boleto → chave da nota | null
  const [nomes, setNomes] = useState({});       // chave da nota ou do boleto sem nota → nome digitado
  const [extra, setExtra] = useState({});       // código do boleto → { vencimento, valor } quando o código não traz
  const [datas, setDatas] = useState({});       // chave da nota ou do boleto sem nota → emissão digitada
  const [fornecedores, setFornecedores] = useState([]);
  const [fotos, setFotos] = useState([]);       // em leitura ou com erro: { id, nome, file, url, ordem, erro, tentar, ilegiveis, refeita, semChave }
  const [processando, setProcessando] = useState(null); // { texto, feitas, total }: toma a tela inteira
  const [repetidos, setRepetidos] = useState([]);       // já enviados antes: saíram do lote
  const [fim, setFim] = useState(null);                 // depois de cadastrar: o que aconteceu com cada boleto
  const [resultado, setResultado] = useState(false);    // depois das fotos: "tudo certo" ou "reenvie estas"
  const ordem = useRef(Date.now());             // posição na pilha: as fotos terminam de ler fora de ordem

  const grava = (l) => { atual.current = l; setLeituras(l); };
  // Apaga do servidor a foto que nenhum papel do lote usa. As que foram para o cadastro nunca saem.
  const cadastradas = useRef(new Set());
  const apagaFoto = (path) => { if (path && !cadastradas.current.has(path) && !atual.current.some((l) => l.foto === path)) dbBillPhotosRemove([path]); };
  // Acrescenta uma leitura; o mesmo papel fotografado duas vezes entra uma vez só.
  const junta = (l) => {
    const igual = atual.current.find((x) => mesmaLeitura(x, l));
    if (igual && !(igual.semChave && !l.semChave) && !(igual.conferirData && !l.conferirData)) return false;
    if (igual) { grava(atual.current.map((x) => (x === igual ? { ...l, ordem: x.ordem } : x))); apagaFoto(igual.foto); return true; } // a foto nova leu melhor
    grava([...atual.current, l].sort((a, b) => a.ordem - b.ordem));
    return true;
  };

  // ---------- fotos ----------
  const tiraFoto = (f) => { URL.revokeObjectURL(f.url); setFotos((p) => p.filter((x) => x.id !== f.id)); };
  const lerUmaFoto = async (f) => {
    let path = null;
    const marca = (erro, tentar, ilegiveis) => setFotos((p) => p.map((x) => (x.id === f.id ? { ...x, erro, tentar, ilegiveis } : x)));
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
      if (!r.leituras.length) return falha(r.falhas ? "Achei um boleto, mas não li o valor. Fotografe mais de perto e com luz." : r.semTotal ? "Achei a nota, mas não li o total. Fotografe a folha onde aparece o total, ou dispense esta." : "Não encontrei boleto, nota nem pedido nesta foto.");
      if (atual.current.length + r.leituras.length > LOTE_MAX) return falha(`O lote aceita até ${LOTE_MAX} papéis. Cadastre este antes de continuar.`, true);
      const borrada = (l) => l.semCodigo || (l.chaveIlegivel && !f.semChave);
      const novas = r.leituras.filter((l, i) => !borrada(l) && junta({ ...l, ...(l.chaveIlegivel && { conferirData: true }), ordem: f.ordem + i / 100 })).length;
      const noLote = (l) => atual.current.some((x) => mesmaLeitura(x, l));
      // Outra foto leu o papel que faltava: o cartão dele sai da lista.
      setFotos((p) => p.filter((x) => !x.ilegiveis?.every(noLote)));
      const ilegiveis = r.leituras.filter((l) => borrada(l) && !noLote(l));
      apagaFoto(path); // papel repetido: a primeira foto já está guardada
      const semLinha = ilegiveis.filter((l) => l.semCodigo).length;
      if (ilegiveis.length) return marca(`Não li ${[semLinha && `a linha digitável ${semLinha > 1 ? `de ${semLinha} boletos` : "do boleto"}`, semLinha < ilegiveis.length && "a chave de acesso da nota (os 44 números)"].filter(Boolean).join(" nem ")}. Tire outra foto, de perto, com luz e sem tremer.`, false, r.falhas ? undefined : ilegiveis);
      if (r.falhas) return marca(`Li ${r.leituras.length} papel(éis) desta foto, mas faltou ${r.falhas}. Fotografe só o que faltou.`);
      tiraFoto(f);
      if (!novas) setMsg(`${f.nome}: este papel já estava no lote.`);
    } catch (e) { falha(e?.message || "Não foi possível abrir esta foto."); }
  };
  const processa = async (novas) => {
    const lista = novas.map((f) => ({ ...f, id: ++ordem.current, ordem: ordem.current }));
    let feitas = 0;
    const avanca = () => setProcessando({ texto: "Lendo as fotos", feitas, total: lista.length });
    setMsg(null); setFotos((p) => [...p, ...lista]); avanca();
    // Três por vez: rápido sem travar o celular.
    const fila = [...lista];
    await Promise.all([0, 1, 2].map(async () => { while (fila.length) { await lerUmaFoto(fila.shift()); feitas++; avanca(); } }));
    setProcessando(null); setResultado(true);
  };
  const escolheuFotos = (e) => {
    const lista = [...e.target.files].map((file) => ({ file, nome: file.name, url: URL.createObjectURL(file) }));
    e.target.value = "";
    if (lista.length) processa(lista);
  };
  // Lê de novo só uma foto, no próprio cartão: com outro arquivo ou com o mesmo.
  const repete = (f, file, semChave) => {
    const n = { ...f, erro: null, ilegiveis: undefined, semChave, ...(file ? { refeita: true, file, nome: file.name, url: URL.createObjectURL(file) } : {}) };
    if (file) URL.revokeObjectURL(f.url);
    setMsg(null); setFotos((p) => p.map((x) => (x.id === f.id ? n : x)));
    return lerUmaFoto(n);
  };
  const vivas = useRef(fotos); vivas.current = fotos;
  useEffect(() => () => vivas.current.forEach((f) => URL.revokeObjectURL(f.url)), []);
  const ruins = fotos.filter((f) => f.erro).length, lendo = fotos.length - ruins;
  // Fechar descarta o lote; com papéis lidos, pede um segundo toque.
  const avisou = useRef(false);
  const fechar = () => {
    if (lendo || processando) return window.showToast?.("Espere terminar de processar", { tone: "warn" });
    if (atual.current.length && !avisou.current) {
      avisou.current = true; setTimeout(() => { avisou.current = false; }, 5000);
      return window.showToast?.(`Feche de novo para descartar ${atual.current.length} papel(éis) deste lote`, { tone: "warn", ttl: 5000 });
    }
    const paths = new Set(atual.current.map((l) => l.foto));
    atual.current = []; paths.forEach(apagaFoto);
    onClose();
  };
  const tirar = (l) => {
    grava(atual.current.filter((x) => x.chave !== l.chave)); setMsg(null);
    apagaFoto(l.foto);
  };

  const notas = leituras.filter((l) => l.tipo === "nota"), boletos = leituras.filter((l) => l.tipo === "boleto");

  const classificar = async () => {
    setProcessando({ texto: "Juntando as notas aos boletos" });
    try { await juntarNotas(); } finally { setProcessando(null); }
  };
  const juntarNotas = async () => {
    const [{ data: r, error }, f] = await Promise.all([dbBillBatch("classify", { tenantId: data.tid, leituras: atual.current }), dbListSuppliers(data.tid)]);
    if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 6000 }); return; }
    if (r.duplicados.length) {
      const saem = atual.current.filter((l) => r.duplicados.includes(l.chave));
      grava(atual.current.filter((l) => !saem.includes(l))); saem.forEach((l) => apagaFoto(l.foto));
    }
    const rep = r.duplicados.map((c) => ({ chave: c, status: "duplicado", ...(r.repetidos?.[c] && { antes: r.repetidos[c] }), leitura: boletos.find((b) => b.chave === c) }));
    setRepetidos(rep);
    if (boletos.length === rep.length) { // nada novo para conferir: diz isso e termina
      const fotosNotas = new Set(atual.current.map((l) => l.foto));
      grava([]); fotosNotas.forEach(apagaFoto); setResultado(false); setFim(rep);
      return;
    }
    setFornecedores((f?.data || []).filter((s) => !String(s.cnpj || "").replace(/\D/g, "")));
    setDestino(Object.fromEntries(r.grupos.flatMap((g) => g.boletos.map((b) => [b, g.nota]))));
    setResultado(false);
    setIa(r);
  };

  // ---------- grupos da conferência ----------
  const infoIA = (chave) => ia?.grupos.find((g) => (g.nota || g.boletos[0]) === chave);
  // Sem vencimento/valor no código: vale o digitado; antes disso, o que a IA leu na foto.
  const venc = (b) => b.vencimento || (extra[b.chave]?.vencimento ?? b.sugestao?.vencimento) || "";
  const valorTxt = (b) => extra[b.chave]?.valor ?? (b.sugestao?.valor ? String(b.sugestao.valor).replace(".", ",") : "");
  const valor = (b) => b.valor || _loteNum(valorTxt(b));
  const nomeDe = (g) => nomes[g.id] ?? (g.nota && !g.nota.semChave ? g.nota.nome : g.nota?.nome || g.boletos[0]?.nome) ?? "";
  const hoje = new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD do aparelho
  // Com a chave lida, o mês é certo: nota antiga é antiga mesmo e vai para Revisar. Sem ela, pergunta a data.
  const comData = (g) => {
    const papel = g.nota || (g.boletos[0].consumo ? {} : g.boletos[0]), lida = papel.emissao || (papel.mes && `${papel.mes}-${new Date(papel.mes.slice(0, 4), papel.mes.slice(5), 0).getDate()}`);
    const certa = /^\d{44}$/.test(g.nota?.chave || ""), estranha = !papel.emissao && lida > hoje ? null : dataEstranha(lida, hoje); // só o mês: usa o último dia
    const pergunta = g.boletos.length > 0 && !!(papel.conferirData || (estranha && !(certa && estranha === "antiga")));
    const digitada = pergunta ? datas[g.id] || "" : null;
    const nova = digitada ? { emissao: digitada, mes: digitada.slice(0, 7) } : {};
    return {
      ...g, pergunta, digitada, lida, nota: g.nota && { ...g.nota, ...nova }, boletos: g.nota || !digitada ? g.boletos : g.boletos.map((b) => ({ ...b, emissao: digitada })),
      semData: pergunta && (!digitada || digitada > hoje),
      antigo: dataEstranha(pergunta ? digitada : lida, hoje) === "antiga" || g.boletos.some((b) => dataEstranha(venc(b), hoje) === "antiga"),
    };
  };
  const grupos = !ia ? [] : [
    ...notas.map((n) => {
      const bs = boletos.filter((b) => destino[b.chave] === n.chave), nota = notaDoGrupo(n, bs);
      return { id: n.chave, nota, boletos: bs, forn: ia.fornecedores[nota.doc] || (n.pedido && !nota.doc && bs.map((b) => ia.contas[b.chave]).find(Boolean)) || null };
    }),
    ...boletos.filter((b) => !destino[b.chave]).map((b) => ({ id: b.chave, nota: null, boletos: [b], forn: ia.fornecedores[b.cnpj] || (!b.cnpj && ia.contas[b.chave]) || null })),
  ].map(comData).map((g) => {
    const antes = infoIA(g.id), mexido = !antes || antes.boletos.length !== g.boletos.length || g.boletos.some((b) => !antes.boletos.includes(b.chave));
    const contas = (g.nota && g.forn && ia.contasDoFornecedor[g.forn.id]) || [];
    return {
      ...g, boletos: [...g.boletos].sort((a, b) => venc(a).localeCompare(venc(b))), info: mexido ? null : antes,
      contaNova: contas.length > 0 && g.boletos.some((b) => b.conta && !contas.includes(b.conta)),
      outro: g.boletos.find((b) => outroRecebedor(b, g.nota)),
      falta: g.boletos.length > 0 && (g.semData || (!g.forn && !nomeDe(g).trim()) || g.boletos.some((b) => !venc(b) || !valor(b))),
    };
  });
  const comBoleto = grupos.filter((g) => g.boletos.length), faltando = comBoleto.filter((g) => g.falta).length;
  const total = boletos.reduce((s, b) => s + (valor(b) || 0), 0);

  const cadastrar = async () => {
    comBoleto.forEach((g) => [g.nota, ...g.boletos].forEach((l) => l?.foto && cadastradas.current.add(l.foto)));
    const { data: r, error } = await dbBillBatch("save", {
      tenantId: data.tid,
      grupos: comBoleto.map((g) => {
        const nome = nomeDe(g).trim(), existente = nome && fornecedores.find((s) => s.name.toLowerCase() === nome.toLowerCase());
        return {
          nota: g.nota,
          fornecedor: g.forn ? null : { id: existente?.id || null, nome },
          boletos: g.boletos.map((b) => ({ leitura: b, vencimento: venc(b), valor: valor(b), sugestao: ia.sugestoes?.[b.chave] })),
        };
      }),
    });
    if (error) { window.showToast?.(`Erro ao cadastrar: ${error.message}. O lote continua aqui; boleto já gravado não entra de novo.`, { tone: "crit", ttl: 8000 }); return; }
    const erros = r.resultados.filter((x) => x.status === "erro");
    const itens = r.resultados.map((x) => {
      const g = comBoleto.find((y) => y.boletos.some((b) => b.chave === x.codigo)), b = g?.boletos.find((y) => y.chave === x.codigo);
      return { chave: x.codigo, status: x.status, motivo: x.motivo, antes: x.antes, quem: g?.forn?.nome || (g && nomeDe(g)), valor: b && valor(b), venc: b && venc(b) };
    });
    await data.reload();
    if (!erros.length) {
      grava([]); new Set(notas.map((n) => n.foto)).forEach(apagaFoto); // nota sem boleto não é cadastrada
      setIa(null); setFim([...itens, ...repetidos]); return;
    }
    const ficam = new Set(erros.flatMap((x) => [x.codigo, destino[x.codigo]]));
    grava(atual.current.filter((l) => ficam.has(l.chave)));
    const foram = itens.length - erros.length;
    setIa(null); setMsg(`${foram ? `${foram} boleto(s) já foram enviados. ` : ""}${erros.length} não entrou(aram): ${erros[0].motivo}`);
  };

  const linha = { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px 12px", padding: "9px 0", borderTop: "1px solid var(--line-soft)", fontSize: 13 };
  const nomeNota = (n) => `${n.pedido ? "Pedido" : "Nota"} ${n.numero || "sem número"}`;
  const titulo = (l) => (l.tipo === "nota" ? nomeNota(l) : _bolBRL(valor(l)));
  const detalhe = (l) => (l.tipo === "nota" ? [l.mes && `emitida em ${_loteMes(l.mes)}`, l.total && `total ${_bolBRL(l.total)}`].filter(Boolean).join(" · ") : l.consumo ? "conta de consumo" : venc(l) ? `vence ${_bolDate(venc(l))}` : "sem vencimento");

  // Uma linha por boleto: o que é e onde foi parar.
  const enviado = (a) => a && `já enviado em ${new Date(a.enviado).toLocaleDateString("pt-BR")}${{ ready: " · está em A pagar", scheduled: " · agendado", paid: " · já pago", needs_review: " · está em Revisar", awaiting_supplier: " · aguarda aprovar o fornecedor" }[a.status] || ""}`;
  const linhaFim = (x) => {
    const rep = ["duplicado", "rejected"].includes(x.status), a = x.antes;
    const [tom, onde] = rep ? ["warn", "Repetido, não entrou"] : { ready: ["ok", "Em A pagar"], awaiting_supplier: ["info", "Aprovar fornecedor"], needs_review: ["warn", "Em Revisar"], uploaded: ["warn", "Em Revisar"] }[x.status] || ["crit", "Com erro"];
    const vence = a?.vencimento || x.venc || x.leitura?.vencimento, quanto = a?.valor ?? x.valor ?? x.leitura?.valor;
    return (
      <div key={x.chave} style={linha}>
        <span style={{ flex: 1, minWidth: 170 }}>
          <strong style={{ display: "block", fontSize: 14, color: "var(--fg-0)" }}>{a?.fornecedor || x.quem || x.leitura?.nome || "Boleto"}</strong>
          <span className="tnum" style={{ color: "var(--fg-2)" }}>{[quanto && _bolBRL(quanto), vence && `vence ${_bolDate(vence)}`, rep ? enviado(a) : x.status !== "ready" && x.motivo].filter(Boolean).join(" · ")}</span>
        </span>
        <CkPill tone={tom}>{onde}</CkPill>
      </div>
    );
  };
  if (fim && !camera) {
    const novos = fim.filter((x) => !["duplicado", "rejected"].includes(x.status)).length, rep = fim.length - novos;
    return (
      <Modal title={novos ? `${novos} boleto(s) adicionado(s)` : "Nenhum boleto foi adicionado"} onClose={onClose} width={640}
        subtitle={!rep ? "Nenhum era repetido." : novos ? `${rep} repetido(s) ficou(aram) de fora.` : rep > 1 ? "Todos já tinham sido enviados antes." : "Este boleto já tinha sido enviado antes."}
        footer={<>
          <button className="btn" onClick={() => { setFim(null); setRepetidos([]); setMsg(null); setDestino({}); setNomes({}); setExtra({}); setDatas({}); setCamera(!!mobile); }}>Enviar outros</button>
          <button className="btn" data-variant="primary" onClick={onClose}>Fechar</button>
        </>}>
        <div role="status">{fim.map(linhaFim)}</div>
      </Modal>
    );
  }
  if (camera) {
    return <window.CameraFotos dica="Um papel por foto, inteiro e com luz" onClose={() => (leituras.length || fotos.length ? setCamera(false) : onClose())} onFinalizar={(l) => { setCamera(false); processa(l); }} />;
  }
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
    <CkBusyButton variant="primary" onClick={classificar} disabled={!boletos.length || fotos.length > 0} busyLabel="Juntando notas e boletos…">
      {lendo ? "Processando…" : ruins ? `Falta refazer ${ruins} foto(s)` : "Juntar e conferir"}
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
                {mobile ? "Tirar outra" : "Reenviar foto"}
                <input type="file" accept={mobile ? "image/*" : LOTE_TIPOS} capture={mobile ? "environment" : undefined} aria-label={`Reenviar ${f.nome}`} onChange={(e) => e.target.files[0] && repete(f, e.target.files[0])} style={{ position: "absolute", inset: 0, opacity: 0, cursor: "pointer" }} />
              </label>
            )}
            {f.refeita && f.ilegiveis?.every((l) => l.chaveIlegivel) && <CkBusyButton size="sm" busyLabel="Processando…" onClick={() => repete(f, null, true)}>Usar sem a chave</CkBusyButton>}
            <button type="button" className="btn" data-variant="ghost" data-size="sm" style={{ justifyContent: "center" }} onClick={() => tiraFoto(f)}>Dispensar</button>
          </>}
        </div>
      ))}
    </div>
  );

  if (!ia && resultado) {
    return (
      <Modal title={ruins ? "Reenvie as fotos abaixo" : lendo ? "Processando" : "Tudo certo"} onClose={fechar} width={640}
        subtitle={ruins ? `${ruins} foto(s) não deu para ler. Refaça ou dispense cada uma para continuar. O resto já está no lote.` : lendo ? "Lendo a foto reenviada." : "Todas as fotos foram lidas."}
        footer={<><button className="btn" onClick={() => (mobile ? setCamera(true) : setResultado(false))} disabled={lendo > 0}>{mobile ? "Tirar mais fotos" : "Adicionar mais"}</button>{seguir}</>}>
        <div style={{ display: "grid", gap: 14 }}>
          <div role="status" className="tnum" style={{ padding: "12px 14px", borderRadius: 10, border: "1px solid var(--line)", fontSize: 14 }}>
            <strong>{notas.length} nota(s) e {boletos.length} boleto(s)</strong> no lote · {_bolBRL(total)}
            {!boletos.length && <span style={{ display: "block", marginTop: 4, color: "var(--warn)" }}>Falta pelo menos um boleto para continuar.</span>}
          </div>
          {msg && <div role="status" style={{ fontSize: 13.5, fontWeight: 600, color: "var(--warn)" }}>{msg}</div>}
          {reenviar}
        </div>
      </Modal>
    );
  }

  if (!ia) {
    return (
      <Modal title="Foto do boleto" subtitle="Fotografe os boletos e as notas fiscais. A IA junta cada nota aos boletos dela." onClose={fechar} width={640}
        footer={<>
          <button className="btn" onClick={fechar}>Fechar</button>
          {seguir}
        </>}>
        <div style={{ display: "grid", gap: 14 }}>
          {mobile ? <button className="btn" data-variant="primary" onClick={() => setCamera(true)} style={{ height: 46, justifyContent: "center" }}><I.Camera size={17} /> Tirar fotos</button> : (
          <div>
            <label className="btn" style={{ height: 46, width: "100%", justifyContent: "center", cursor: "pointer", position: "relative" }}>
              <I.Plus size={16} /> Adicionar fotos ou PDFs
              <input type="file" multiple accept={LOTE_TIPOS} onChange={escolheuFotos} aria-label="Adicionar fotos ou PDFs"
                style={{ position: "absolute", inset: 0, opacity: 0, cursor: "pointer" }} />
            </label>
            <span style={{ display: "block", marginTop: 6, fontSize: 12, color: "var(--fg-3)" }}>Escolha várias de uma vez. Um papel por foto, inteiro e com luz.</span>
          </div>
          )}
          {reenviar}
          {msg && <div role="status" style={{ fontSize: 13.5, fontWeight: 600, color: "var(--warn)" }}>{msg}</div>}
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
    <Modal title="Conferir o lote" subtitle={`${boletos.length} boleto(s) · ${_bolBRL(total)}. Compare com o papel antes de cadastrar.`} onClose={fechar} width={820}
      footer={<>
        <button className="btn" onClick={() => setIa(null)} style={{ marginRight: "auto" }}>Voltar</button>
        <CkBusyButton variant="primary" onClick={cadastrar} disabled={!boletos.length || faltando > 0} busyLabel="Cadastrando…">{faltando ? `Falta completar ${faltando}` : `Cadastrar ${boletos.length} boleto(s)`}</CkBusyButton>
      </>}>
      <datalist id="lote-fornecedores">{fornecedores.map((s) => <option key={s.id} value={s.name} />)}</datalist>
      <div style={{ display: "grid", gap: 12 }}>
        {repetidos.length > 0 && (
          <div role="alert" style={{ padding: "10px 14px 4px", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 10 }}>
            <strong style={{ display: "block", fontSize: 13.5, paddingBottom: 8 }}>{repetidos.length} boleto(s) repetido(s) saiu(íram) do lote</strong>
            {repetidos.map(linhaFim)}
          </div>
        )}
        {ia.aviso && <div role="alert" style={{ fontSize: 13, padding: "10px 14px", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 10 }}>{ia.aviso}</div>}
        {grupos.map((g) => {
          const conf = g.info && g.nota && g.boletos.length > 0 && LOTE_CONF[g.info.confianca], iguais = g.boletos.every((b) => valor(b) === valor(g.boletos[0]));
          return (
            <section key={g.id} style={{ border: `1px solid ${g.falta || g.contaNova || g.outro || g.antigo ? "var(--warn-line)" : "var(--line)"}`, borderRadius: 12, padding: "14px 16px" }}>
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 10px" }}>
                <strong style={{ fontSize: 14.5, color: "var(--fg-0)" }}>{g.nota ? nomeNota(g.nota) : "Boleto sem nota"}{g.forn ? ` · ${g.forn.nome}` : ""}</strong>
                {conf && <CkPill tone={conf.tone}>{conf.label}</CkPill>}
                {g.boletos.length > 1 && <CkPill>{g.boletos.length} parcelas{iguais ? "" : " · valores diferentes"}</CkPill>}
              </div>
              <div className="tnum" style={{ fontSize: 12.5, color: "var(--fg-3)", margin: "3px 0 8px" }}>
                {[g.nota?.mes && `competência ${_loteMes(g.nota.mes)}`, g.nota?.total && g.boletos.length > 0 && (Math.abs(g.boletos.reduce((s, b) => s + (valor(b) || 0), 0) - g.nota.total) < 0.06 ? "valor confere com o total" : `total ${_bolBRL(g.nota.total)} é diferente dos boletos`), g.nota?.doc && `CNPJ ${_bolCnpj(g.nota.doc)}`, (g.nota ? !g.nota.mes && g.boletos.length > 0 : !g.boletos[0].emissao) && "competência pelo vencimento", !g.nota && g.boletos[0].cnpj && `CNPJ ${_bolCnpj(g.boletos[0].cnpj)}`, g.info?.motivo].filter(Boolean).join(" · ")}
              </div>
              {g.pergunta && (
                <div style={{ marginBottom: 8 }}>
                  <FormRow label={g.nota ? "Qual é a data de emissão que está na nota?" : "Qual é a data do documento que está no boleto?"}
                    hint={g.lida ? `A leitura deu ${_bolDate(g.lida)}${dataEstranha(g.lida, hoje) ? ", que parece errada" : ", mas a foto não deixou conferir"}. Olhe no papel e digite.` : "A foto não deixou ler. Olhe no papel e digite."}>
                    <input className="input" type="date" max={hoje} value={g.digitada} onChange={(e) => setDatas((p) => ({ ...p, [g.id]: e.target.value }))} style={{ width: 170 }} />
                  </FormRow>
                  {g.digitada > hoje && <div role="alert" style={{ fontSize: 13, color: "var(--crit)", fontWeight: 600 }}>Esta data ainda não chegou.</div>}
                </div>
              )}
              {g.antigo && <div role="alert" style={{ fontSize: 13, color: "var(--warn)", fontWeight: 600, marginBottom: 8 }}>Data de mais de 2 meses atrás. Confira no papel; se cadastrar assim, vai para o Financeiro revisar.</div>}
              {g.contaNova && <div style={{ fontSize: 13, color: "var(--warn)", fontWeight: 600, marginBottom: 8 }}>A conta que recebe é diferente dos boletos anteriores deste fornecedor. Vai para o Financeiro revisar.</div>}
              {g.outro && <div style={{ fontSize: 13, color: "var(--warn)", fontWeight: 600, marginBottom: 8 }}>Quem recebe o boleto ({g.outro.nome || _bolCnpj(g.outro.cnpj)}) não é quem emitiu a nota. Confira se estão juntos certo; se cadastrar assim, vai para o Financeiro revisar.</div>}
              {g.boletos.filter((b) => ia.parecidos?.[b.chave]).map((b) => { const a = ia.parecidos[b.chave]; return (
                <div key={b.chave} role="alert" style={{ fontSize: 13, color: "var(--crit)", fontWeight: 600, marginBottom: 8 }}>Pode ser repetido: {a.fornecedor || "um boleto"} de {_bolBRL(a.valor)}, com o mesmo vencimento, {enviado(a)}. <button type="button" className="btn" data-size="sm" style={{ marginLeft: 4 }} onClick={() => tirar(b)}>É o mesmo, tirar do lote</button></div>
              ); })}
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
                      {notas.map((n) => <option key={n.chave} value={n.chave}>{nomeNota(n)}{ia.fornecedores[n.doc] ? ` · ${ia.fornecedores[n.doc].nome}` : ""}</option>)}
                    </select>
                  )}
                </div>
              ))}
              {g.boletos.length > 0 && !g.forn && (
                <div style={{ paddingTop: 10 }}>
                  <FormRow label="Fornecedor" hint={g.nota ? "Escolha um já cadastrado ou digite o nome. O CNPJ da nota fica salvo para as próximas." : g.boletos[0].cnpj ? "Confira o nome lido no boleto ou escolha um já cadastrado." : "Sem nota, o Financeiro confirma o CNPJ na revisão."}>
                    <input className="input" list="lote-fornecedores" value={nomeDe(g)} onChange={(e) => setNomes((p) => ({ ...p, [g.id]: e.target.value }))} />
                  </FormRow>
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
