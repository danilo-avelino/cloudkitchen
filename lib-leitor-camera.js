// Leitor de código de barras em fotos (iPhone não tem BarcodeDetector, por isso o
// zxing-wasm). Só é baixado quando alguém envia uma foto.
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import wasmUrl from "zxing-wasm/reader/zxing_reader.wasm?url";

prepareZXingModule({ overrides: { locateFile: (path, prefix) => (path.endsWith(".wasm") ? wasmUrl : prefix + path) } });

// Códigos de boleto e nota (44 dígitos) que aparecem numa imagem.
export async function lerImagem(arquivo) {
  const achados = await readBarcodes(arquivo, { formats: ["ITF", "Code128"], tryHarder: true, maxNumberOfSymbols: 10 });
  return achados.map((a) => a.text).filter((t) => t.length === 44);
}
