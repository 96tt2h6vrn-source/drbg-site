// Checks an organization config and returns a list of plain-English problems (empty = OK).
// Used by the build (front end) and by the API at start-up, so a bad config fails loudly
// at deploy time instead of breaking a scout's report later.
const HEX = /^#[0-9a-f]{6}$/i;
const COLOR_KEYS = ["page", "primary", "deep", "deep2", "onDeepSoft", "accent", "accentInk", "accentSoft"];
const RESERVED = ["kind", "proj", "photo", "g", "id", "draft", "metrics", "note", "sources", "bio", "sum", "focus"];

export function validate(c) {
  const p = [];
  const need = (cond, msg) => { if (!cond) p.push(msg); };
  need(c && typeof c === "object", "Config must be a JSON object");
  if (!c || typeof c !== "object") return p;

  need(/^[a-z0-9-]{2,30}$/.test(c.id || ""), "id: 2-30 lowercase letters, digits or dashes (it names the data store, so never change it after launch)");
  need(c.org?.name && c.org?.shortName, "org.name and org.shortName are required");

  need(typeof c.brand?.logo === "string" && c.brand.logo.endsWith(".svg"), "brand.logo: path to an .svg file under public/, e.g. /brand/logo.svg");
  for (const mode of ["light", "dark"]) for (const k of COLOR_KEYS)
    need(HEX.test(c.brand?.colors?.[mode]?.[k] || ""), `brand.colors.${mode}.${k}: a 6-digit hex colour like #2C6498`);
  need(c.brand?.fonts?.display && c.brand?.fonts?.body, "brand.fonts.display and brand.fonts.body are required (CSS font-family lists)");

  const scale = c.grading?.scale;
  need(Array.isArray(scale) && scale.length >= 2, "grading.scale: at least two grades");
  if (Array.isArray(scale)) {
    const vals = scale.map(s => s.value);
    need(vals.every(v => Number.isInteger(v)), "grading.scale: every value must be a whole number");
    need(vals.every((v, i) => i === 0 || v > vals[i - 1]), "grading.scale: list values from lowest to highest");
    need(scale.every(s => s.label), "grading.scale: every grade needs a label");
  }
  need(c.grading?.notEvaluated?.short, "grading.notEvaluated.short is required (e.g. NE)");

  need(Array.isArray(c.projection?.levels), "projection.levels: a list (can be empty)");

  const secs = c.sections || {};
  need(Object.keys(secs).length > 0, "sections: at least one graded section");
  for (const [id, s] of Object.entries(secs)) {
    need(/^[a-z][a-z0-9]{0,11}$/.test(id), `sections.${id}: ids are short lowercase words`);
    need(s.title && Array.isArray(s.tools) && s.tools.length, `sections.${id}: needs a title and at least one tool`);
  }

  const tpls = c.templates;
  need(Array.isArray(tpls) && tpls.length, "templates: at least one report template (e.g. Position player)");
  if (Array.isArray(tpls)) for (const t of tpls) {
    need(/^[a-z][a-z0-9]{0,11}$/.test(t.id || ""), `templates: "${t.id}" ids are short lowercase words`);
    need(t.label, `templates.${t.id}: label is required`);
    need(Array.isArray(t.sections) && t.sections.length && t.sections.every(s => secs[s]), `templates.${t.id}: sections must list ids from "sections"`);
  }

  const fields = c.profile?.fields;
  need(Array.isArray(fields) && fields.some(f => f.key === "name"), "profile.fields: a list that includes the name field");
  if (Array.isArray(fields)) for (const f of fields) {
    need(/^[a-zA-Z][a-zA-Z0-9]{0,15}$/.test(f.key || ""), `profile.fields: "${f.key}" keys are short letters/digits`);
    need(!RESERVED.includes(f.key), `profile.fields: "${f.key}" is reserved`);
    need(f.label, `profile.fields.${f.key}: label is required`);
  }

  const areas = c.plan?.areas;
  need(Array.isArray(areas), "plan.areas: a list (can be empty)");
  if (Array.isArray(areas)) for (const a of areas)
    need(a.title && a.see && a.plan && !RESERVED.includes(a.see) && !RESERVED.includes(a.plan), `plan.areas: "${a.title}" needs title, see and plan keys`);

  return p;
}

// All free-text keys a report can store (used by the API's sanitizer).
export const textKeys = c => [...new Set([
  ...c.profile.fields.map(f => f.key),
  ...c.plan.areas.flatMap(a => [a.see, a.plan]),
  "bio", "sum", "focus",
])];
export const allTools = c => [...new Set(Object.values(c.sections).flatMap(s => s.tools))];
