/**
 * Parse amoCRM x-www-form-urlencoded bracket notation into nested JS objects.
 * Example: leads[status][0][id]=123 -> { leads: { status: [{ id: "123" }] } }
 */
export function parseNestedForm(rawBody) {
  const params = new URLSearchParams(rawBody);
  const root = {};

  for (const [fullKey, value] of params.entries()) {
    const parts = [];
    const matchHead = fullKey.match(/^([^[]+)/);
    if (!matchHead) continue;
    parts.push(matchHead[1]);

    const bracketRegex = /\[([^\]]*)\]/g;
    let m;
    while ((m = bracketRegex.exec(fullKey)) !== null) {
      parts.push(m[1]);
    }

    let cursor = root;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isLast = i === parts.length - 1;
      const nextPart = parts[i + 1];
      const nextIsIndex = nextPart !== undefined && /^\d+$/.test(nextPart);

      if (isLast) {
        if (part === "" && Array.isArray(cursor)) {
          cursor.push(value);
        } else {
          cursor[part] = value;
        }
      } else {
        const key = part === "" ? String(Object.keys(cursor).length) : part;
        if (cursor[key] === undefined || typeof cursor[key] !== "object") {
          cursor[key] = nextIsIndex ? [] : {};
        }
        cursor = cursor[key];
      }
    }
  }

  return root;
}

/**
 * Extract normalized webhook events from an amoCRM webhook payload.
 */
export function normalizeAmoWebhookEvents(payload) {
  const events = [];
  const account = payload.account || null;

  for (const entity of ["leads", "contacts", "companies", "task"]) {
    const block = payload[entity];
    if (!block || typeof block !== "object") continue;

    for (const [action, items] of Object.entries(block)) {
      const list = Array.isArray(items)
        ? items.filter(Boolean)
        : Object.values(items || {}).filter(Boolean);

      for (const item of list) {
        events.push({
          entity,
          action,
          id: item.id ? Number(item.id) : null,
          pipeline_id: item.pipeline_id ? Number(item.pipeline_id) : null,
          status_id: item.status_id ? Number(item.status_id) : null,
          old_status_id: item.old_status_id ? Number(item.old_status_id) : null,
          account,
          raw: item,
        });
      }
    }
  }

  return events;
}
