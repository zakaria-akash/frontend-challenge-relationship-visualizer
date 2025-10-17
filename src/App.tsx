import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

/**
 * Relationship Visualizer — no external libs
 * - Real-time parsing while typing
 * - Accepts canonical format and a "new format" (see below)
 * - Invalid objects are ignored (no UI errors)
 * - Age-based visual differentiation (color + size)
 * - Draggable nodes
 *
 * Canonical person format:
 * {
 *   id: number|string,
 *   name: string,
 *   age: number,
 *   relations?: [{ id: number|string, relation: string }]
 * }
 *
 * New person format (also supported & normalized):
 * {
 *   personId: number|string,
 *   fullName: string,
 *   years: number,
 *   links?: [{ to: number|string, type: string }]
 * }
 */

// Type for a relation link within a Person object.
type Relation = { id: string; relation: string };
// Type for the canonical Person object structure.
type Person = { id: string; name: string; age: number; relations?: Relation[] };

// Type for a node in the visual graph, derived from a Person.
type GraphNode = {
  id: string; // Unique identifier, from Person.id
  label: string; // Display name, from Person.name
  age: number; // Age, from Person.age
  degree: number; // Number of connections to other nodes
  x: number; // X-coordinate on the SVG canvas
  y: number; // Y-coordinate on the SVG canvas
  pinned?: boolean; // Flag to indicate if the node has been manually moved
};

// Type for a link between two nodes in the visual graph.
type GraphLink = { source: string; target: string; relation: string };

// --- Utils: parsing & normalization -----------------------------------------

/** Clamps a number between a minimum and maximum value. */
const clamp = (n: number, min: number, max: number) =>
  Math.max(min, Math.min(max, n));

/**
 * Strips JavaScript-style comments from a string.
 * Handles both single-line (//) and multi-line (/* ... *\/) comments.
 */
function stripComments(input: string): string {
  // remove /* ... */ blocks
  const noBlock = input.replace(/\/\*[\s\S]*?\*\//g, "");
  // remove // ... line comments
  return noBlock.replace(/(^|\s)\/\/.*$/gm, "$1");
}

/**
 * Sanitizes a JavaScript object literal string to make it parseable as JSON.
 * - Replaces single quotes with double quotes for string values.
 * - Adds double quotes to unquoted object keys.
 * - Removes trailing commas from objects and arrays.
 */
function sanitizeToJson(input: string): string {
  let s = stripComments(input);

  // Replace single quotes with double quotes (strings)
  s = s.replace(/'([^'\\]*(\\.[^'\\]*)*)'/g, `"$1"`);

  // Quote unquoted keys: { key: ... } or , key: ...
  s = s.replace(/([{\s,])([a-zA-Z_]\w*)\s*:/g, '$1"$2":');

  // Remove trailing commas in objects/arrays
  s = s.replace(/,(\s*[}\]])/g, "$1");

  return s;
}

/**
 * Extract all balanced {...} blocks from the text.
 * We do a simple brace scanner that respects string literals and escapes.
 * This allows us to find object-like structures in free-form text.
 */
function extractObjectBlocks(text: string): string[] {
  const s = text;
  const blocks: string[] = [];
  let i = 0;
  const n = s.length;
  let start = -1;
  let depth = 0;
  let inStr: '"' | "'" | null = null;
  let escape = false;

  // Iterate through the string character by character.
  while (i < n) {
    const ch = s[i];

    if (inStr) {
      // We are inside a string literal.
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === inStr) {
        inStr = null;
      }
      i++;
      continue;
    }

    // We are not inside a string literal.
    if (ch === '"' || ch === "'") {
      // Start of a string literal.
      inStr = ch as '"' | "'";
      i++;
      continue;
    }

    if (ch === "{") {
      // An opening brace.
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      // A closing brace.
      depth--;
      if (depth === 0 && start !== -1) {
        // We've found a complete, balanced block.
        blocks.push(s.slice(start, i + 1));
        start = -1;
      }
    }

    i++;
  }

  return blocks;
}

/**
 * Tries to parse a string block as JSON after sanitizing it.
 * If the initial parse fails, it attempts to wrap the string in an array `[]`
 * to handle comma-separated lists of objects.
 * Returns the parsed object/array, or null on failure.
 */
function tryParseBlock<T = unknown>(block: string): T | null {
  const jsonish = sanitizeToJson(block);
  try {
    return JSON.parse(jsonish) as T;
  } catch {
    try {
      return JSON.parse(`[${jsonish}]`) as T;
    } catch {
      return null;
    }
  }
}

/** Type guard to check if an object conforms to the canonical Person format. */
function isCanonicalPerson(o: any): o is Person {
  return (
    o &&
    (typeof o.id === "number" || typeof o.id === "string") &&
    typeof o.name === "string" &&
    typeof o.age === "number" &&
    (o.relations === undefined ||
      (Array.isArray(o.relations) &&
        o.relations.every(
          (r: any) =>
            r &&
            (typeof r.id === "number" || typeof r.id === "string") &&
            typeof r.relation === "string"
        )))
  );
}

/** Checks if an object conforms to the "new format" structure. */
function isNewFormat(o: any): boolean {
  return (
    o &&
    (typeof o.personId === "number" || typeof o.personId === "string") &&
    typeof o.fullName === "string" &&
    typeof o.years === "number"
  );
}

/** Normalizes an object from the "new format" to the canonical Person format. */
function normalizeNewFormat(o: any): Person {
  const id = String(o.personId);
  const name = o.fullName;
  const age = Number(o.years);
  const relations: Relation[] | undefined = Array.isArray(o.links)
    ? o.links
        .filter(
          (l: any) =>
            l &&
            (typeof l.to === "number" || typeof l.to === "string") &&
            typeof l.type === "string"
        )
        .map((l: any) => ({ id: String(l.to), relation: String(l.type) }))
    : undefined;

  return { id, name, age, relations };
}

/**
 * A generator function that recursively flattens a nested structure of arrays and objects.
 * It yields each object it finds, effectively creating a flat stream of objects.
 * e.g., `[ {a:1}, [ {b:2}, {c:3} ] ]` becomes `{a:1}`, then `{b:2}`, then `{c:3}`.
 */
function* flattenObjects(input: any): Generator<any, void, unknown> {
  if (Array.isArray(input)) {
    for (const item of input) yield* flattenObjects(item);
  } else if (input && typeof input === "object") {
    yield input;
  }
}

/**
 * Parses a free-form text string to extract all valid Person objects.
 * It orchestrates the extraction, sanitization, parsing, and normalization process.
 */
function parsePersonsFromText(text: string): Person[] {
  const blocks = extractObjectBlocks(text);
  const out: Person[] = [];

  // Process each extracted block.
  for (const b of blocks) {
    const parsed = tryParseBlock<any>(b);
    if (!parsed) continue;

    // Flatten the parsed result (which could be an object or array of objects).
    for (const obj of flattenObjects(parsed)) {
      // Check if it's the canonical format.
      if (isCanonicalPerson(obj)) {
        out.push({
          id: String(obj.id),
          name: obj.name,
          age: Number(obj.age),
          relations: Array.isArray(obj.relations)
            ? obj.relations
                .filter(
                  (r) =>
                    r &&
                    (typeof r.id === "number" || typeof r.id === "string") &&
                    typeof r.relation === "string"
                )
                .map((r) => ({ id: String(r.id), relation: r.relation }))
            : undefined,
        });
        continue;
      }
      // Check if it's the "new format" and normalize it.
      if (isNewFormat(obj)) {
        out.push(normalizeNewFormat(obj));
      }
    }
  }

  // Deduplicate persons by their ID, letting the last one found win.
  const map = new Map<string, Person>();
  for (const p of out) map.set(p.id, p);
  return Array.from(map.values());
}

// --- Graph building & layout -------------------------------------------------

/**
 * Builds the graph structure (nodes and links) from a list of persons.
 * @param persons An array of Person objects.
 * @returns An object containing arrays of GraphNode and GraphLink.
 */
function buildGraph(persons: Person[]): {
  nodes: GraphNode[];
  links: GraphLink[];
} {
  // Create a map for quick lookup of persons by their ID.
  const idToPerson = new Map<string, Person>();
  for (const p of persons) idToPerson.set(p.id, p);

  const links: GraphLink[] = [];
  for (const p of persons) {
    // Create links for each relation, ensuring the target person exists.
    if (!Array.isArray(p.relations)) continue;
    for (const r of p.relations) {
      if (idToPerson.has(r.id)) {
        links.push({
          source: p.id,
          target: String(r.id),
          relation: r.relation,
        });
      }
    }
  }

  // Calculate the degree (number of connections) for each node.
  const degree = new Map<string, number>();
  for (const l of links) {
    degree.set(l.source, (degree.get(l.source) || 0) + 1);
    degree.set(l.target, (degree.get(l.target) || 0) + 1);
  }

  // Create the final array of nodes.
  const nodes: GraphNode[] = persons.map((p) => ({
    id: p.id,
    label: p.name,
    age: p.age,
    degree: degree.get(p.id) || 0,
    x: 0,
    y: 0,
  }));

  return { nodes, links };
}

/** Determines the fill color for a node based on age. */
function ageColor(age: number): string {
  if (age < 13) return "#60a5fa"; // child - blue-400
  if (age < 20) return "#34d399"; // teen - emerald-400
  if (age < 65) return "#f59e0b"; // adult - amber-500
  return "#9ca3af"; // senior - gray-400
}

/** Determines the stroke color for a node based on age. */
function ageStroke(age: number): string {
  if (age < 13) return "#1d4ed8"; // blue-700
  if (age < 20) return "#059669"; // emerald-600
  if (age < 65) return "#b45309"; // amber-700
  return "#4b5563"; // gray-600
}

/** Determines the radius for a node based on age. */
function ageRadius(age: number): number {
  // 12..28 px approx
  return clamp(10 + (age / 10) * 3, 12, 28);
}

/**
 * Computes initial positions for nodes in a radial layout.
 * The node with the highest degree is placed in the center, and others are
 * arranged in a circle around it.
 */
function computeInitialPositions(
  nodes: GraphNode[],
  width: number,
  height: number
): Record<string, { x: number; y: number }> {
  const W = width || 800;
  const H = height || 600;
  const cx = W / 2;
  const cy = H / 2;

  // Try to find a "center" as the highest-degree node; fallback to first
  const sorted = [...nodes].sort((a, b) => (b.degree || 0) - (a.degree || 0));
  const centerId = sorted[0]?.id;

  const pos: Record<string, { x: number; y: number }> = {};
  if (!nodes.length) return pos;

  // Place center in the middle
  if (centerId) pos[centerId] = { x: cx, y: cy };

  // Place others on a ring
  const others = nodes.filter((n) => n.id !== centerId);
  const ringR = Math.min(W, H) * 0.35;
  const n = others.length;

  for (let i = 0; i < n; i++) {
    const angle = (i / n) * Math.PI * 2;
    pos[others[i].id] = {
      x: cx + ringR * Math.cos(angle),
      y: cy + ringR * Math.sin(angle),
    };
  }

  return pos;
}

// --- Component ---------------------------------------------------------------

const App: React.FC = () => {
  const [text, setText] = useState<string>(
    () => `// You can type anything here. The visual updates in real-time.
// Canonical format persons:
{
  id: 1,
  name: "John Doe",
  age: 30,
  relations: [
    { id: 2, relation: "spouse" },
    { id: 3, relation: "child" }
  ]
}

{
  id: 2,
  name: "Jane Doe",
  age: 28,
  relations: [
    { id: 1, relation: "spouse" },
    { id: 3, relation: "parent" }
  ]
}

// "New format" example (also supported):
person: {
  personId: "3",
  fullName: 'Jimmy Doe',
  years: 6,
  links: [
    { to: 1, type: 'child' },
    { to: 2, type: 'child' }
  ]
}

// Try adding more people in either format — invalid shapes are silently ignored.
`
  );

  // Parse the text into Person objects. Memoized to run only when text changes.
  const persons = useMemo(() => parsePersonsFromText(text), [text]);
  // Build graph nodes and links from the parsed persons. Memoized.
  const { nodes: rawNodes, links } = useMemo(
    () => buildGraph(persons),
    [persons]
  );

  // State to hold the positions and pinned status of each node.
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [positions, setPositions] = useState<
    Record<string, { x: number; y: number; pinned?: boolean }>
  >({});
  const [size, setSize] = useState({ w: 0, h: 0 });

  // Use ResizeObserver to get the dimensions of the SVG container and update state.
  useEffect(() => {
    const el = svgRef.current?.parentElement;
    if (!el) return;
    const obs = new ResizeObserver(() => {
      setSize({ w: el.clientWidth, h: el.clientHeight });
    });
    obs.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => obs.disconnect();
  }, []);

  // Effect to manage node positions:
  // - Assigns initial positions to new nodes that appear.
  // - Removes positions for nodes that are no longer present.
  useEffect(() => {
    const next = { ...positions };
    const have = new Set(Object.keys(next));
    const currentIds = new Set(rawNodes.map((n) => n.id));

    // Add new nodes that don't have a position yet.
    const missing = rawNodes.filter((n) => !have.has(n.id));
    if (missing.length) {
      // Calculate initial positions for all current nodes.
      const initial = computeInitialPositions(rawNodes, size.w, size.h);
      for (const m of missing) {
        const p = initial[m.id];
        next[m.id] = {
          x: p?.x ?? size.w / 2,
          y: p?.y ?? size.h / 2,
          pinned: false,
        };
      }
    }

    // Remove stale nodes that are no longer in the graph.
    for (const oldId of have) {
      if (!currentIds.has(oldId)) delete next[oldId];
    }

    setPositions(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawNodes, size.w, size.h]);

  // Merge the raw node data with their current positions for rendering. Memoized.
  const nodes: GraphNode[] = useMemo(() => {
    return rawNodes.map((n) => {
      const p = positions[n.id];
      return { ...n, x: p?.x ?? 0, y: p?.y ?? 0, pinned: p?.pinned };
    });
  }, [rawNodes, positions]);

  // Ref to store information about the node currently being dragged.
  const draggingRef = useRef<{ id: string; dx: number; dy: number } | null>(
    null
  );

  const onPointerDown = useCallback(
    // Handles the start of a drag operation on a node.
    (e: React.PointerEvent, id: string) => {
      const svg = svgRef.current;
      if (!svg) return;
      const pt = svg.createSVGPoint();
      pt.x = e.clientX;
      pt.y = e.clientY;
      const ctm = svg.getScreenCTM();
      // Transform screen coordinates to SVG coordinates.
      const p = ctm
        ? pt.matrixTransform(ctm.inverse())
        : { x: e.clientX, y: e.clientY };

      const curr = positions[id];
      if (!curr) return;
      draggingRef.current = { id, dx: curr.x - p.x, dy: curr.y - p.y };
      // Capture the pointer to ensure move/up events are received even if the cursor leaves the element.
      (e.target as Element).setPointerCapture(e.pointerId);
    },
    [positions]
  );

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    // Handles the pointer move event, updating the position of the dragged node.
    const drag = draggingRef.current;
    if (!drag) return;
    const svg = svgRef.current;
    if (!svg) return;

    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const ctm = svg.getScreenCTM();
    // Transform screen coordinates to SVG coordinates.
    const p = ctm
      ? pt.matrixTransform(ctm.inverse())
      : { x: e.clientX, y: e.clientY };

    setPositions((prev) => {
      const curr = prev[drag.id];
      if (!curr) return prev;
      const x = p.x + drag.dx;
      const y = p.y + drag.dy;
      // Update the position and mark the node as 'pinned' so it doesn't get repositioned.
      return { ...prev, [drag.id]: { ...curr, x, y, pinned: true } };
    });
  }, []);

  const onPointerUp = useCallback((e: React.PointerEvent) => {
    // Handles the end of a drag operation.
    if (draggingRef.current) {
      draggingRef.current = null;
      try {
        (e.target as Element).releasePointerCapture(e.pointerId);
      } catch {}
    }
  }, []);

  // Build a quick index for nodes when drawing links
  // This avoids searching the nodes array for each link. Memoized.
  const nodeById = useMemo(() => {
    const m = new Map<string, GraphNode>();
    for (const n of nodes) m.set(n.id, n);
    return m;
  }, [nodes]);

  /** Calculates the midpoint between two nodes, used for placing relation labels. */
  function midPoint(a: GraphNode, b: GraphNode) {
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  return (
    <div className="flex h-screen bg-gray-50">
      {/* LEFT: editor */}
      <div className="w-1/3 h-full border-r border-gray-200">
        <div className="h-full p-4 flex flex-col gap-3">
          <div className="text-sm text-gray-600">
            Type anything. Valid person objects will be visualized.
          </div>
          {/* Text area for user input */}
          <textarea
            className="flex-1 p-4 font-mono text-sm border rounded-lg outline-none focus:ring-2 focus:ring-indigo-300 bg-white"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="magic here..."
            spellCheck={false}
          />
          {/* Legend for the age-based colors */}
          <div className="text-xs text-gray-500">
            <div className="flex items-center gap-2">
              <span
                className="inline-block w-3 h-3 rounded"
                style={{ background: "#60a5fa" }}
              />
              <span>Child (&lt;13)</span>
            </div>
            <div className="flex items-center gap-2">
              <span
                className="inline-block w-3 h-3 rounded"
                style={{ background: "#34d399" }}
              />
              <span>Teen (13–19)</span>
            </div>
            <div className="flex items-center gap-2">
              <span
                className="inline-block w-3 h-3 rounded"
                style={{ background: "#f59e0b" }}
              />
              <span>Adult (20–64)</span>
            </div>
            <div className="flex items-center gap-2">
              <span
                className="inline-block w-3 h-3 rounded"
                style={{ background: "#9ca3af" }}
              />
              <span>Senior (65+)</span>
            </div>
          </div>
        </div>
      </div>

      {/* RIGHT: graph */}
      <div className="w-2/3 h-full relative">
        {/* SVG container for the graph visualization */}
        <svg
          ref={svgRef}
          className="w-full h-full"
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
        >
          {/* SVG Background */}
          <rect x={0} y={0} width="100%" height="100%" fill="#ffffff" />

          {/* Edges (Links) */}
          <g stroke="#cbd5e1" strokeWidth={1.5}>
            {/* Draw a line for each link */}
            {links.map((l, idx) => {
              const a = nodeById.get(l.source);
              const b = nodeById.get(l.target);
              if (!a || !b) return null;
              return (
                <g key={`link-${idx}`}>
                  <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
                </g>
              );
            })}
          </g>

          {/* Relation Labels */}
          <g fontSize={10} fill="#6b7280">
            {/* Draw a text label for each link */}
            {links.map((l, idx) => {
              const a = nodeById.get(l.source);
              const b = nodeById.get(l.target);
              if (!a || !b) return null;
              const m = midPoint(a, b);
              return (
                <text
                  key={`lbl-${idx}`}
                  x={m.x}
                  y={m.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  className="select-none"
                >
                  {l.relation}
                </text>
              );
            })}
          </g>

          {/* Nodes */}
          <g>
            {/* Draw a circle and label for each node */}
            {nodes.map((n) => {
              const fill = ageColor(n.age);
              const stroke = ageStroke(n.age);
              const r = ageRadius(n.age);
              return (
                <g
                  key={n.id}
                  transform={`translate(${n.x},${n.y})`}
                  className="cursor-pointer select-none"
                  onPointerDown={(e) => onPointerDown(e, n.id)}
                >
                  {/* The visual circle for the node */}
                  <circle r={r} fill={fill} stroke={stroke} strokeWidth={2} />
                  <title>
                    {n.label} • {n.age}
                  </title>
                  {/* The text label below the node */}
                  <text
                    y={r + 14}
                    textAnchor="middle"
                    className="fill-gray-700"
                    style={{ fontSize: 12 }}
                  >
                    {n.label}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>

        {/* Subtle overlay info (no errors ever displayed) */}
        <div className="absolute top-2 right-3 text-xs text-gray-500 bg-white/70 backdrop-blur px-2 py-1 rounded border">
          {nodes.length} person{nodes.length === 1 ? "" : "s"} · {links.length}{" "}
          connection
          {links.length === 1 ? "" : "s"}
        </div>
      </div>
    </div>
  );
};

export default App;
