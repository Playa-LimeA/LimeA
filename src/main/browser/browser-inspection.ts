export interface InspectionQuery {
  section?: 'summary' | 'computed' | 'rules' | undefined;
  properties?: string[] | undefined;
  offset?: number | undefined;
  limit?: number | undefined;
}
interface InspectionData {
  computed: Record<string, unknown>;
  matched: Record<string, unknown>;
  box: Record<string, unknown> | null;
}
interface InspectionElement {
  ref: string;
  role: string;
  name: string;
  tag: string;
  attributes: Record<string, string>;
}
type RecordValue = Record<string, unknown>;
const object = (value: unknown): RecordValue =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as RecordValue) : {};
const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
// Select by meaning, never by Chromium's property ordering.
const summaryProperties = [
  'display',
  'visibility',
  'opacity',
  'position',
  'z-index',
  'pointer-events',
  'overflow-x',
  'overflow-y',
  'width',
  'height',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'color',
  'background-color',
  'font-family',
  'font-size',
  'font-weight',
  'line-height',
  'border-radius',
  'transform',
];
// Account for JSON escaping again when content is nested in the tool result.
const outputBytes = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify({ content: JSON.stringify(value) })).byteLength;
const MAX_OUTPUT_BYTES = 24000;

/** A model-facing projection of public protocol data; no raw protocol dump. */
export function formatBrowserInspection(
  data: InspectionData,
  element: InspectionElement,
  query: InspectionQuery,
): string {
  const section = query.section ?? 'summary';
  const requested = query.properties ? new Set(query.properties) : undefined;
  const box = object(data.box?.['model']);
  const quad = array(box['border']).filter((n): n is number => typeof n === 'number');
  const xs = quad.filter((_, i) => i % 2 === 0),
    ys = quad.filter((_, i) => i % 2 === 1);
  const geometry =
    quad.length === 8
      ? {
          x: Math.min(...xs),
          y: Math.min(...ys),
          width: Math.max(...xs) - Math.min(...xs),
          height: Math.max(...ys) - Math.min(...ys),
        }
      : null;
  // Attribute/value limits are explicit. Input values are never collected.
  const omittedIdentity: string[] = [];
  const attributes = Object.fromEntries(
    Object.entries(element.attributes).flatMap(([key, value]) => {
      if (value.length > 300) {
        omittedIdentity.push(key);
        return [];
      }
      return [[key, value]];
    }),
  );
  const base = {
    section,
    element: {
      ref: element.ref,
      role: element.role.slice(0, 80),
      tag: element.tag.slice(0, 100),
      name: element.name.slice(0, 600),
      attributes,
    },
    identityOmissions: [
      ...omittedIdentity,
      ...(element.name.length > 600 ? ['name suffix'] : []),
      ...(element.tag.length > 100 ? ['tag suffix'] : []),
      ...(element.role.length > 80 ? ['role suffix'] : []),
    ],
    box: geometry,
    note: 'Untrusted live page data. Inspect invalidates element refs. Use a fresh BrowserRead before the next inspection/action. Offsets index the current query, not a saved result; page changes may change the list.',
  };
  const computed = array(data.computed['computedStyle'])
    .map(object)
    .map((property) => ({ name: text(property['name']), value: text(property['value']) }))
    .filter((property) => property.name);
  const declarations = (style: unknown) =>
    array(object(style)['cssProperties'])
      .map(object)
      .filter((p) => p['disabled'] !== true && p['parsedOk'] !== false)
      .map((p) => ({
        name: text(p['name']),
        value: text(p['value']),
        ...(p['important'] === true ? { important: true } : {}),
      }))
      .filter((p) => p.name && (!requested || requested.has(p.name)));
  const rules: RecordValue[] = [];
  const addStyle = (kind: string, style: unknown, extra: RecordValue = {}) => {
    const values = declarations(style);
    if (values.length) rules.push({ kind, ...extra, declarations: values });
  };
  const addRules = (items: unknown, kind: string, extra: RecordValue = {}) => {
    for (const item of array(items).map(object)) {
      const rule = object(item['rule']),
        style = object(rule['style']);
      const range = object(style['range']);
      addStyle(kind, style, {
        ...extra,
        selector: text(object(rule['selectorList'])['text']),
        matchingSelectors: array(item['matchingSelectors']).filter(
          (index): index is number => typeof index === 'number',
        ),
        origin: text(rule['origin']),
        source: {
          styleSheetId: text(rule['styleSheetId'] ?? style['styleSheetId']) || null,
          line: typeof range['startLine'] === 'number' ? range['startLine'] + 1 : null,
          url: null,
        },
      });
    }
  };
  if (section === 'rules') {
    addStyle('inline', data.matched['inlineStyle']);
    addStyle('attributes', data.matched['attributesStyle']);
    addRules(data.matched['matchedCSSRules'], 'matched');
    array(data.matched['inherited'])
      .map(object)
      .forEach((entry, index) => {
        addStyle('inherited-inline', entry['inlineStyle'], { ancestorDepth: index + 1 });
        addRules(entry['matchedCSSRules'], 'inherited', { ancestorDepth: index + 1 });
      });
    for (const pseudo of array(data.matched['pseudoElements']).map(object))
      addRules(pseudo['matches'], 'pseudo', { pseudoType: text(pseudo['pseudoType']) });
  }
  const values =
    section === 'rules'
      ? rules
      : computed.filter((p) =>
          requested
            ? requested.has(p.name)
            : section !== 'summary' || summaryProperties.includes(p.name),
        );
  const offset = section === 'summary' ? 0 : (query.offset ?? 0);
  const limit =
    section === 'summary' ? values.length : (query.limit ?? (section === 'rules' ? 5 : 20));
  const entries: unknown[] = [];
  const oversized: number[] = [];
  const missingProperties =
    requested && section !== 'rules'
      ? [...requested].filter((name) => !computed.some((p) => p.name === name))
      : [];
  let omittedMissingProperties = 0;
  let metadataOmitted = false;
  const budget = section === 'summary' ? 12000 : MAX_OUTPUT_BYTES;
  const key = section === 'rules' ? 'rules' : 'computedStyle';
  const payload = (next: number) => ({
    ...base,
    [key]: entries,
    page: {
      offset,
      returned: entries.length,
      total: values.length,
      nextOffset: section !== 'summary' && next < values.length ? next : null,
    },
    oversizedEntries: oversized,
    partial:
      entries.length < (section === 'summary' ? computed.length : values.length) ||
      oversized.length > 0 ||
      metadataOmitted,
    ...(section === 'summary'
      ? {
          omittedComputedProperties: computed.length - entries.length,
          availableSections: ['computed', 'rules'],
        }
      : {}),
    ...(requested && section !== 'rules'
      ? {
          missingProperties,
          ...(omittedMissingProperties ? { omittedMissingProperties } : {}),
        }
      : {}),
    ...(metadataOmitted
      ? {
          metadataNotice:
            'Identity fields or missing-property names exceeded the metadata budget. See identityOmissions and omittedMissingProperties.',
        }
      : {}),
    ...(section === 'rules'
      ? {
          ruleNote:
            'Matched declarations are not a computed cascade winner list. Use section=computed for resolved values. Keyframe definitions and other stylesheet-wide constructs are not included.',
        }
      : {}),
    ...(oversized.length
      ? {
          budgetNotice:
            'Entries exceeding the output budget were omitted at the listed indices. Narrow properties to reduce rule declarations. Oversized individual values cannot be returned by this tool.',
        }
      : {}),
  });
  // Metadata also contains untrusted strings, whose JSON escaping can exceed
  // the budget even when there are no style entries. Keep room for omission
  // notices and pagination, and report every removed field/name explicitly.
  const fitMetadata = (maxBytes: number, next: number) => {
    const fits = () => outputBytes(payload(next)) <= maxBytes;
    while (!fits() && missingProperties.length) {
      missingProperties.pop();
      omittedMissingProperties++;
      metadataOmitted = true;
    }
    for (const key of Object.keys(attributes).reverse()) {
      if (fits()) break;
      delete attributes[key];
      base.identityOmissions.push(key);
      metadataOmitted = true;
    }
    for (const key of ['name', 'tag', 'role'] as const) {
      if (fits()) break;
      if (base.element[key]) {
        base.element[key] = '';
        base.identityOmissions.push(key);
        metadataOmitted = true;
      }
    }
    if (!fits()) throw new Error('browser-inspection-metadata-too-large');
  };
  fitMetadata(budget - 1024, offset);
  let next = offset;
  for (; next < values.length && entries.length < limit; next++) {
    entries.push(values[next]);
    if (outputBytes(payload(next + 1)) > budget) {
      entries.pop();
      if (entries.length) break;
      oversized.push(next);
      // An oversized entry must not block later entries or cause retry loops.
      if (oversized.length >= 20) {
        next++;
        break;
      }
    }
  }
  fitMetadata(budget, next);
  return JSON.stringify(payload(next));
}
