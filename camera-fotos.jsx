// camera-fotos.jsx — câmera do celular para fotografar vários papéis (entrada no estoque e boletos em lote).
// Usada como window.CameraFotos; onFinalizar recebe [{ id, file, nome, url }].

const camQualidade = { width: { ideal: 3840 }, height: { ideal: 2160 } };
const camTemFlash = (s) => !!s?.getVideoTracks()[0]?.getCapabilities?.().torch;
const camAbre = (video) => navigator.mediaDevices.getUserMedia({ audio: false, video: { ...video, ...camQualidade } });
const camPara = (s) => s?.getTracks().forEach((t) => t.stop());

// Celular com várias lentes: o navegador pode escolher uma traseira sem flash. Procura a que tem.
async function camComFlash(atual) {
  const usada = atual.getVideoTracks()[0].getSettings().deviceId;
  const outras = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput" && d.deviceId !== usada && /back|tras|rear/i.test(d.label));
  if (!outras.length) return atual;
  camPara(atual); // o Android só abre uma câmera por vez
  for (const d of outras) {
    const s = await camAbre({ deviceId: { exact: d.deviceId } }).catch(() => null);
    if (camTemFlash(s)) return s;
    camPara(s);
  }
  return camAbre({ facingMode: { ideal: "environment" } });
}

// Câmera de tela cheia: tira uma foto atrás da outra e só entrega quando a pessoa finaliza.
function CameraFotos({ dica, onFinalizar, onClose }) {
  const video = useRef(null), stream = useRef(null), entregou = useRef(false), ocupada = useRef(false);
  const [fotos, setFotos] = useState([]); // { id, file, nome, url }
  const [pronta, setPronta] = useState(false), [erro, setErro] = useState(null), [tirando, setTirando] = useState(false), [sair, setSair] = useState(false);
  const [flash, setFlash] = useState(null); // null = aparelho sem controle de flash
  const [mudando, setMudando] = useState(false), querFlash = useRef(true), mexendo = useRef(false);
  const aplicaFlash = async () => {
    const s = stream.current;
    if (!camTemFlash(s)) { setFlash(null); return; }
    try { await s.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: querFlash.current }] }); setFlash(querFlash.current); }
    catch { setFlash(false); }
  };
  const trocaFlash = async () => {
    if (mexendo.current) return;
    mexendo.current = true; setMudando(true); querFlash.current = !flash;
    await aplicaFlash();
    mexendo.current = false; setMudando(false);
  };
  const vivas = useRef(fotos); vivas.current = fotos;
  useEffect(() => {
    let saiu = false;
    const abre = async () => {
      try {
        let s = await camAbre({ facingMode: { ideal: "environment" } });
        const mostra = async () => {
          if (saiu) { camPara(s); return; }
          stream.current = s; video.current.srcObject = s;
          await video.current.play(); // o Chrome só informa o flash com o vídeo rodando
        };
        await mostra();
        if (!saiu && !camTemFlash(s)) {
          const outra = await camComFlash(s);
          if (outra !== s) { s = outra; await mostra(); }
        }
        if (saiu) return;
        await aplicaFlash();
        if (!saiu) { setErro(null); setPronta(true); }
      } catch (e) { if (!saiu) setErro(e?.name === "NotAllowedError" ? "O navegador bloqueou a câmera. Libere nas permissões do site ou use o botão abaixo." : "Não foi possível abrir a câmera aqui. Use o botão abaixo."); }
    };
    // O celular pode desligar a câmera quando a pessoa troca de aplicativo.
    const voltou = () => {
      if (document.hidden || !stream.current) return;
      if (stream.current.getVideoTracks()[0]?.readyState === "ended") { setPronta(false); abre(); } else aplicaFlash();
    };
    abre();
    document.addEventListener("visibilitychange", voltou);
    return () => {
      saiu = true; document.removeEventListener("visibilitychange", voltou);
      camPara(stream.current);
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
        if (querFlash.current) aplicaFlash(); // tirar a foto pode apagar a luz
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
    <div role="dialog" aria-label="Tirar fotos" style={{ position: "fixed", inset: 0, zIndex: 250, display: "flex", flexDirection: "column", background: "#000", color: "#fff" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "calc(10px + env(safe-area-inset-top)) 14px 10px" }}>
        <button type="button" className="btn" onClick={fecha} aria-label="Fechar a câmera" style={claro}>{sair ? `Descartar ${n} foto(s)?` : <I.X size={18} style={{ color: "#fff", stroke: "#fff" }} />}</button>
        <span style={{ flex: 1, fontSize: 13, textAlign: "center" }}>{dica}</span>
        {pronta && (flash === null
          ? <span style={{ fontSize: 12, maxWidth: 84, textAlign: "right" }}>Flash indisponível</span>
          : <button type="button" className="btn" onClick={trocaFlash} disabled={mudando} aria-pressed={flash} style={flash ? { color: "#000", background: "#ffd54a", border: "1px solid #ffd54a" } : claro}>{mudando ? "Aguarde…" : flash ? "Flash ligado" : "Flash desligado"}</button>)}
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

window.CameraFotos = CameraFotos;
