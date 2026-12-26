// Cards de orientação do salmão na TV do Bônus Nippon: trocam sozinhos a cada 12 s.
// As gramas são preenchidas em Ajustes (settings.grams, por `id`); vazias aparecem como "___ g".

const C = {
  fg0: "#16181b", fg2: "#474c53", line: "#e5e1d9", strong: "#d2cdc3", blue: "#0f6c8c", ok: "#1e7a4c", crit: "#b42318",
  paper: "#faf9f6", salmon: "#f47230", fat: "#ffd9c4", nori: "#22302b", steel: "#aeb4bb",
};
const ROTATE_MS = 12000;

// Partes dos desenhos (viewBox 400 × 140).
const Stripes = ({ x, y, n, gap, h, slant }) => Array.from({ length: n }, (_, i) => (
  <path key={i} d={`M${x + i * gap} ${y} l${-slant} ${h}`} stroke={C.fat} strokeWidth="4" />
));
const Board = () => <rect x="30" y="112" width="340" height="12" rx="6" fill={C.strong} />;
const Caption = ({ x, color, children }) => <text x={x} y="134" textAnchor="middle" fontSize="17" fontWeight="600" fill={color}>{children}</text>;
const Niguiri = ({ x, t }) => (
  <g transform={`translate(${x} 14)`}>
    <path d="M30 96 Q18 96 20 80 Q24 58 48 56 H132 Q156 58 160 80 Q162 96 150 96 Z" fill="#fff" stroke={C.strong} strokeWidth="2" />
    <path d={`M12 68 Q22 ${60 - t} 56 ${58 - t} H124 Q158 ${60 - t} 168 68 Q164 74 152 68 Q138 60 122 60 H58 Q42 60 28 68 Q16 74 12 68 Z`} fill={C.salmon} />
    {[58, 82, 106, 130].map((q) => <path key={q} d={`M${q} ${59 - t} L${q - 9} 60`} stroke={C.fat} strokeWidth="4" />)}
  </g>
);

const ART = {
  niguiri: <><Niguiri x={8} t={12} /><Niguiri x={212} t={30} /><Caption x={98} color={C.ok}>certo</Caption><Caption x={302} color={C.crit}>grosso</Caption></>,
  sashimi: <>
    {[60, 130, 200, 270].map((x) => (
      <g key={x} transform={`translate(${x} 34)`}>
        <path d="M22 0 H76 Q84 2 80 12 L62 70 Q60 76 52 76 H4 Q-4 74 0 64 Z" fill={C.salmon} />
        <Stripes x={34} y={4} n={3} gap={15} h={66} slant={20} />
      </g>
    ))}
    <Board />
  </>,
  meta: (
    <g transform="translate(110 22)">
      <path d="M30 104 Q18 104 20 88 Q24 68 48 66 H132 Q156 68 160 88 Q162 104 150 104 Z" fill="#fff" stroke={C.strong} strokeWidth="2" />
      <path d="M6 34 Q18 8 54 8 H126 Q162 8 174 34 Q168 42 154 34 Q140 26 122 26 H58 Q40 26 26 34 Q12 42 6 34 Z" fill={C.salmon} />
      <Stripes x={62} y={9} n={4} gap={22} h={17} slant={7} />
      <path d="M90 40 V56 M83 50 L90 58 L97 50" stroke={C.blue} strokeWidth="4" strokeLinecap="round" />
    </g>
  ),
  uramaki: [78, 160, 242, 324].map((x) => (
    <g key={x}>
      <circle cx={x} cy="68" r="37" fill="#fff" stroke={C.strong} strokeWidth="2" />
      <circle cx={x} cy="68" r="22" fill={C.nori} />
      <circle cx={x} cy="68" r="18" fill="#fff" />
      <rect x={x - 11} y="57" width="22" height="22" rx="5" fill={C.salmon} />
      {[[-24, -18], [20, -22], [28, 8], [-29, 10], [2, 30]].map(([a, b]) => <circle key={a} cx={x + a} cy={68 + b} r="2.5" fill="#c9a25a" />)}
    </g>
  )),
  temaki: (
    <g transform="translate(120 6) rotate(18 80 60)">
      <path d="M26 30 Q80 -14 134 30 L128 44 H32 Z" fill="#fff" stroke={C.strong} strokeWidth="2" />
      <rect x="50" y="2" width="22" height="42" rx="8" fill={C.salmon} />
      <rect x="78" y="-4" width="22" height="46" rx="8" fill={C.salmon} />
      <path d="M22 32 Q80 54 138 32 L88 126 Q80 134 72 126 Z" fill={C.nori} />
    </g>
  ),
  pele: <>
    <Board />
    <path d="M44 106 H372" stroke="#6b737c" strokeWidth="7" strokeLinecap="round" />
    <path d="M44 100 V62 Q60 44 100 46 L212 58 Q226 84 206 100 Z" fill={C.salmon} />
    <Stripes x={84} y={50} n={4} gap={34} h={46} slant={14} />
    <g transform="translate(200 90) rotate(-4)">
      <path d="M0 0 H128 V13 H26 Q8 12 0 0 Z" fill={C.steel} />
      <rect x="128" y="-1" width="62" height="15" rx="5" fill={C.fg0} />
    </g>
  </>,
  filetar: <>
    <path d="M34 70 Q70 24 170 28 Q280 32 340 62 L372 44 V100 L340 82 Q280 114 170 114 Q70 114 34 70 Z" fill={C.salmon} />
    <path d="M62 70 H338" stroke="#fff" strokeWidth="4" strokeDasharray="10 8" />
    {[110, 146, 182, 218, 254].map((x) => <path key={x} d={`M${x} 62 l8 -20 M${x} 78 l8 20`} stroke={C.fat} strokeWidth="4" strokeLinecap="round" />)}
  </>,
  bloco: <>
    <Board />
    <rect x="60" y="42" width="280" height="68" rx="8" fill={C.salmon} />
    {[116, 172, 228, 284].map((x) => <path key={x} d={`M${x} 32 V112`} stroke="#fff" strokeWidth="5" />)}
    {[88, 144, 200, 256, 312].map((x) => <path key={x} d={`M${x - 18} 22 H${x + 18}`} stroke={C.blue} strokeWidth="4" strokeLinecap="round" />)}
  </>,
  aparas: <>
    <path d="M28 52 Q50 22 110 24 H150 Q170 26 168 52 Q168 84 150 88 H60 Q30 86 28 52 Z" fill={C.salmon} />
    <Stripes x={74} y={30} n={4} gap={26} h={50} slant={16} />
    <path d="M36 22 L162 92 M162 22 L36 92" stroke={C.crit} strokeWidth="7" strokeLinecap="round" />
    <Caption x={98} color={C.crit}>filé: não</Caption>
    <path d="M228 52 H372 Q368 100 330 100 H270 Q232 100 228 52 Z" fill="#fff" stroke={C.strong} strokeWidth="3" />
    {[[246, 34], [272, 26], [298, 34], [324, 26], [344, 36]].map(([x, y]) => <rect key={x} x={x - 9} y={y} width="24" height="18" rx="5" fill={C.salmon} />)}
    <Caption x={300} color={C.ok}>apara: sim</Caption>
  </>,
  conferencia: <>
    <rect x="110" y="66" width="180" height="58" rx="10" fill={C.fg0} />
    <rect x="156" y="80" width="88" height="30" rx="5" fill="#dcebf0" />
    <text x="200" y="102" textAnchor="middle" fontSize="20" fontWeight="600" fill={C.fg0}>10 ×</text>
    <rect x="90" y="54" width="220" height="10" rx="5" fill={C.steel} />
    <path d="M136 50 Q146 28 176 28 H232 Q258 28 266 50 Z" fill={C.salmon} />
    <Stripes x={176} y={31} n={4} gap={18} h={17} slant={6} />
  </>,
  equipe: [92, 200, 308].map((x, i) => (
    <g key={x}>
      <path d={`M${x - 42} 126 Q${x - 40} 84 ${x} 84 Q${x + 40} 84 ${x + 42} 126 Z`} fill={i === 1 ? C.blue : "#9cc0cd"} />
      <circle cx={x} cy="60" r="21" fill="#e8b48f" />
      <path d={`M${x - 22} 52 Q${x - 24} 30 ${x} 28 Q${x + 24} 30 ${x + 22} 52 Z`} fill="#fff" stroke={C.strong} strokeWidth="2" />
      <path d={`M${x - 22} 48 H${x + 22}`} stroke={C.blue} strokeWidth="6" />
    </g>
  )),
};

export const SALMON_CARDS = [
  { id: "niguiri", kind: "Peso certo", title: "Niguiri", field: "Salmão por peça", tips: ["Passou do peso, ajuste o corte antes de seguir.", "Fatia grossa gasta salmão a mais em toda peça."] },
  { id: "sashimi", kind: "Peso certo", title: "Sashimi", field: "Peso por fatia", tips: ["Mesma espessura do começo ao fim do bloco.", "Corte em um movimento só, sem serrar."] },
  { id: "meta", kind: "Peso certo", title: "Metá", field: "Peso por metá", tips: ["Vai em várias peças: um erro aqui se repete em todas.", "Pese uma antes de cortar o resto."] },
  { id: "uramaki", kind: "Peso certo", title: "Uramaki", field: "Salmão por rolo", tips: ["Porcione o recheio antes do pico.", "Tiras iguais, de ponta a ponta do nori."] },
  { id: "temaki", kind: "Peso certo", title: "Temaki", field: "Salmão por temaki", tips: ["Pese a porção, não encha no olho.", "Deixe as porções prontas antes do serviço."] },
  { id: "pele", kind: "Filetagem", title: "Pele o mais rente possível", field: "Carne que pode ficar na pele, por filé", tips: ["Comece pelo rabo e mantenha a pele esticada.", "Faca quase deitada, encostada na pele."] },
  { id: "filetar", kind: "Filetagem", title: "Cuidados ao filetar", field: "Perda aceita por peixe", tips: ["Faca afiada e corte rente à espinha dorsal.", "Passe o dedo e tire as espinhas com pinça."] },
  { id: "bloco", kind: "Filetagem", title: "Blocos iguais antes de fatiar", field: "Peso por bloco", tips: ["Bloco da mesma largura dá fatia do mesmo peso.", "Só fatie depois de tirar toda a pele."] },
  { id: "aparas", kind: "Aproveitamento", title: "Filé não vira batidinho nem patê", field: "Aparas esperadas por filé", tips: ["Batidinho e patê são feitos só com aparas.", "Separe, pese e guarde as aparas na geladeira."] },
  { id: "conferencia", kind: "Conferência", title: "Pese 10 fatias ao abrir o turno", field: "Diferença aceita por fatia", tips: ["Fora do peso, corrija a faca e pese de novo.", "Repita quando trocar quem está no corte."] },
  { id: "equipe", kind: "Equipe", title: "Viu fora do padrão? Corrija o colega", field: "Avise se passar do peso em", tips: ["Fale na hora, com respeito, e mostre o corte certo.", "O bônus é da equipe: todos se ajudam."] },
];

// `fontSize` define a escala do card inteiro (tudo em em).
export function SalmonCards({ grams, fontSize, minHeight }) {
  const [i, setI] = useState(0);
  const n = SALMON_CARDS.length;
  const go = (d) => setI((v) => (v + d + n) % n);
  // Depende de `i`: ao trocar pelos botões, os 12 s recomeçam.
  useEffect(() => {
    const id = setTimeout(() => go(1), ROTATE_MS);
    return () => clearTimeout(id);
  }, [i]);

  const c = SALMON_CARDS[i];
  const tip = { fontWeight: 500, lineHeight: 1.3, color: C.fg0 };
  return (
    <div style={{ fontSize, minHeight, height: "100%", display: "flex", flexDirection: "column", gap: "0.6em" }}>
      <div>
        <div style={{ fontSize: "0.9em", fontWeight: 500, lineHeight: 1.3, color: C.blue }}>{c.kind}</div>
        <div style={{ fontSize: "1.36em", fontWeight: 600, lineHeight: 1.15, letterSpacing: "-0.02em" }}>{c.title}</div>
      </div>
      {/* O desenho cede altura quando o texto do card é mais longo. */}
      <div style={{ flex: "0 1 8.6em", minHeight: "3.5em", boxSizing: "border-box", padding: "0.5em 0", background: C.paper, border: `1px solid ${C.line}`, borderRadius: 8 }}>
        <svg viewBox="0 0 400 140" aria-hidden="true" fill="none" style={{ display: "block", width: "100%", height: "100%" }}>{ART[c.id]}</svg>
      </div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "1em", padding: "0.35em 0.8em", border: `2px dashed ${C.blue}`, borderRadius: 8 }}>
        <span style={{ fontWeight: 500, lineHeight: 1.25, color: C.fg2 }}>{c.field}</span>
        <span style={{ flex: "none", fontSize: "1.9em", fontWeight: 600, lineHeight: 1.2, whiteSpace: "nowrap" }}>{grams?.[c.id] || "___"} g</span>
      </div>
      {c.tips.map((t) => <div key={t} style={tip}>{t}</div>)}
      <div style={{ marginTop: "auto", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <div style={{ fontSize: "0.9em", fontWeight: 500, color: C.fg2 }}>Card {i + 1} de {n}</div>
        <div style={{ display: "flex", gap: 8 }}>
          <ArrowButton label="Card anterior" d="M15 18l-6-6 6-6" onClick={() => go(-1)} />
          <ArrowButton label="Próximo card" d="M9 18l6-6-6-6" onClick={() => go(1)} />
        </div>
      </div>
    </div>
  );
}

function ArrowButton({ label, d, onClick }) {
  return (
    <button type="button" aria-label={label} onClick={onClick} style={{ width: "max(1.76em, 36px)", height: "max(1.76em, 36px)", fontSize: "inherit", padding: 0, background: "#fff", border: `1px solid ${C.strong}`, borderRadius: 10, display: "grid", placeItems: "center", cursor: "pointer" }}>
      <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke={C.fg0} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
    </button>
  );
}
