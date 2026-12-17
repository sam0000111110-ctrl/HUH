// What the backend writes to `users/{uid}`, and what the app writes, read out of their own source
// instead of retyped.
//
// The rules for that document are an allowlist now, and the thing an allowlist has to survive is the
// next person adding a field on the server and nobody noticing it is client-writable. A hand-kept
// list in a test cannot survive that: it is the same remembering the denylist was. So the backend
// side is derived from backend/src on every run, and a field added there shows up in the assertions
// without anyone editing this file.
//
// Only the document itself is matched - `path: \`users/${uid}\`` with nothing after the brace. A
// subcollection (`users/${uid}/friends/...`) is a different document with its own rules.
const fs = require("node:fs");
const path = require("node:path");

// Keys that sit beside `fields` in a setDocument call, and the field list of a deleteDocumentFields
// call. They are not document fields and would be noise in the derived set.
const NOT_A_FIELD = new Set(["merge", "precondition", "updateTime", "path", "fieldPaths"]);

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

/**
 * Every field name the backend writes to a user document, with the first file that writes it.
 * @returns {Map<string, string>} field -> relative source file
 */
function backendUsersDocWrites({ root = path.join(__dirname, "..", "backend", "src") } = {}) {
  const found = new Map();
  const add = (name, file) => {
    if (!found.has(name)) found.set(name, path.relative(path.join(__dirname, ".."), file));
  };
  for (const file of walk(root)) {
    const src = fs.readFileSync(file, "utf8");
    for (const hit of src.matchAll(/path:\s*`users\/\$\{[^}]+\}`/g)) {
      const rest = src.slice(hit.index);
      const close = rest.indexOf("});");
      const call = close === -1 ? rest : rest.slice(0, close);
      // deleteDocumentFields({ path, fieldPaths: [...] })
      for (const array of call.matchAll(/fieldPaths:\s*\[([^\]]*)\]/g)) {
        for (const quoted of array[1].matchAll(/'([^']+)'/g)) add(quoted[1], file);
      }
      // setDocument({ path, fields: {...} }), including the ternary in the age-lock mirror.
      const fieldsAt = call.match(/\bfields:\s*([\s\S]*)$/);
      if (fieldsAt) {
        for (const key of fieldsAt[1].matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*:/g)) {
          if (!NOT_A_FIELD.has(key[1])) add(key[1], file);
        }
      }
    }
  }
  return found;
}

/**
 * The whole backend write set, including the two passes that name their fields in an exported
 * constant instead of inline. Imported, so editing either list reaches the tests without editing
 * them.
 */
async function backendUsersDocFields() {
  const derived = backendUsersDocWrites();
  const { PROFILE_FIELDS_TO_REMOVE } = await import("../backend/src/profileAnonymize.js");
  const { IDENTITY_SCRUB_FIELDS } = await import("../backend/src/identityScrub.js");
  for (const field of [...PROFILE_FIELDS_TO_REMOVE, ...IDENTITY_SCRUB_FIELDS]) {
    if (!derived.has(field)) derived.set(field, "backend/src (exported constant)");
  }
  return derived;
}

// What the app writes to its own profile document, with the line that writes it.
// FirestoreChatService.kt is the only file in the app that touches `users`, and it only ever names
// the signed-in account's own uid: the one read of another account's document is a get, not a write.
const CLIENT_WRITTEN = [
  "displayName", // :85, :124, :648, :674
  "bio", // :649, :681
  "country", // :650, :675
  "gender", // :651, :686
  "photoUrl", // :106, :127
  "profileVisibility", // :96, :710
  "directMessagePermission", // :97, :711
  "age", // :207
  "acceptedTermsAt", // :208
  "acceptedPrivacyAt", // :209
  "email", // :120 - removed by the sign-in heal, never written with a value
  "dob", // :121 - the same
  "updatedAt", // every payload above
];

// The fields both sides write today. Not a decision, a record: the allowlist keeps them writable
// because refusing one breaks the app, and this list is where the next person sees they are still
// contested.
const CONFLICTS = ["displayName", "profileVisibility", "photoUrl", "bio", "country", "email", "dob"];

module.exports = { backendUsersDocWrites, backendUsersDocFields, CLIENT_WRITTEN, CONFLICTS };
