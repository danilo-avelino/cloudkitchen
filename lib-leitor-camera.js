// Leitor de código de barras pela câmera e em fotos (iPhone não tem BarcodeDetector, por isso o
// zxing-wasm). Só é baixado quando alguém abre a câmera ou envia uma foto.
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import wasmUrl from "zxing-wasm/reader/zxing_reader.wasm?url";

prepareZXingModule({ overrides: { locateFile: (path, prefix) => (path.endsWith(".wasm") ? wasmUrl : prefix + path) } });

// Códigos de boleto e nota (44 dígitos) que aparecem numa imagem.
export async function lerImagem(arquivo) {
  const achados = await readBarcodes(arquivo, { formats: ["ITF", "Code128"], tryHarder: true, maxNumberOfSymbols: 10 });
  return achados.map((a) => a.text).filter((t) => t.length === 44);
}

// Lê o vídeo até stop(). onCode só recebe o código visto igual em duas leituras seguidas.
export async function abrirCamera(video, onCode) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
  let ativo = true, anterior = null;
  const stop = () => { ativo = false; stream.getTracks().forEach((t) => t.stop()); video.srcObject = null; };
  try {
    video.srcObject = stream;
    await video.play();
  } catch (e) { stop(); throw e; }
  const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d", { willReadFrequently: true });
  const ler = async () => {
    if (!ativo) return;
    try {
      if (video.videoWidth) {
        canvas.width = video.videoWidth; canvas.height = video.videoHeight;
        ctx.drawImage(video, 0, 0);
        const achados = await readBarcodes(ctx.getImageData(0, 0, canvas.width, canvas.height), { formats: ["ITF", "Code128"], maxNumberOfSymbols: 4 });
        const codigos = achados.map((a) => a.text).filter((t) => t.length === 44);
        if (ativo) codigos.filter((t) => anterior?.includes(t)).forEach(onCode);
        anterior = codigos;
      }
    } catch (e) { console.warn("[câmera]", e); }
    if (ativo) setTimeout(ler, 150);
  };
  ler();
  return stop;
}
