/**
 * Tramoya · Bernarda Alba — almacén compartido de la app.
 * Solo tiene permiso sobre los archivos que crea ella misma (drive.file): una carpeta
 * «Tramoya · app» con el guion (datos-app.json) y las fotos. No ve nada más de tu Drive.
 * Cualquiera con el enlace puede leer; para cambiar algo hace falta la clave del elenco.
 *
 * Instalación (una sola vez):
 *   1. Ejecuta «instalar».
 *   2. Escribe la clave del elenco en CLAVE_NUEVA, ejecuta «fijarClave» y vuelve a dejar CLAVE_NUEVA vacía.
 *   3. Implementar > Nueva implementación > Aplicación web.
 */

const CLAVE_NUEVA = ''; // escribe aquí la clave solo para ejecutar fijarClave, y bórrala después

const TIPOS = ['meta', 'orden', 'ficha', 'bloque', 'tarea', 'lanz', 'cambio', 'foto'];
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';

function props() { return PropertiesService.getScriptProperties(); }
function hash(s) {
  return Utilities.base64Encode(Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256, 'tramoya:' + s, Utilities.Charset.UTF_8));
}
function out(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function limpio(o) {
  const r = {};
  Object.keys(o || {}).forEach(k => {
    const v = o[k];
    if (v === null || v === undefined || v === '' || (typeof v === 'string' && !v.trim())) return;
    r[k] = typeof v === 'string' ? v.trim() : v;
  });
  return r;
}

// ---------- Drive (solo archivos de la app) ----------
function drive(method, url, opts) {
  const r = UrlFetchApp.fetch(url, Object.assign({
    method: method,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true,
  }, opts || {}));
  if (r.getResponseCode() >= 300) throw new Error('Drive ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 200));
  return r;
}
function subirArchivo(meta, bytes, mime) {
  const b = 'tramoya' + Date.now();
  const cabeza = Utilities.newBlob('--' + b + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(meta) + '\r\n--' + b + '\r\nContent-Type: ' + mime + '\r\n\r\n').getBytes();
  const pie = Utilities.newBlob('\r\n--' + b + '--').getBytes();
  const r = drive('post', UPLOAD + '?uploadType=multipart&fields=id', {
    contentType: 'multipart/related; boundary=' + b,
    payload: cabeza.concat(bytes, pie),
  });
  return JSON.parse(r.getContentText()).id;
}

// ---------- Instalación ----------
function instalar() {
  // Si al autorizar se desmarcó algún permiso, Google vuelve a pedirlo aquí
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
  const p = props();
  if (p.getProperty('DATA_ID')) throw new Error('Ya está instalado.');
  const carpeta = JSON.parse(drive('post', DRIVE + '?fields=id', {
    contentType: 'application/json',
    payload: JSON.stringify({ name: 'Tramoya · app', mimeType: 'application/vnd.google-apps.folder' }),
  }).getContentText()).id;
  const datos = { v: 1, nodos: CARGA_INICIAL };
  const dataId = subirArchivo({ name: 'datos-app.json', parents: [carpeta], mimeType: 'application/json' },
    Utilities.newBlob(JSON.stringify(datos), 'application/json').getBytes(), 'application/json');
  p.setProperties({ FOLDER_ID: carpeta, DATA_ID: dataId, VERSION: '1' });
  Logger.log('Instalado. Carpeta «Tramoya · app» creada en tu Drive.');
}

function fijarClave() {
  if (!CLAVE_NUEVA) throw new Error('Escribe la clave en CLAVE_NUEVA (arriba del todo) y vuelve a ejecutar.');
  props().setProperty('CLAVE_HASH', hash(CLAVE_NUEVA));
  Logger.log('Clave guardada. Ahora deja CLAVE_NUEVA vacía otra vez y guarda el proyecto.');
}

// ---------- Lectura ----------
function version() { return Number(props().getProperty('VERSION') || 1); }
function leer() {
  const cache = CacheService.getScriptCache();
  const k = 'datos-' + version();
  const c = cache.get(k);
  if (c) return JSON.parse(c);
  const txt = drive('get', DRIVE + '/' + props().getProperty('DATA_ID') + '?alt=media').getContentText();
  try { cache.put(k, txt, 21600); } catch (e) {}
  return JSON.parse(txt);
}
function guardar(d) {
  d.v = version() + 1;
  const txt = JSON.stringify(d);
  drive('patch', UPLOAD + '/' + props().getProperty('DATA_ID') + '?uploadType=media', {
    contentType: 'application/json', payload: txt,
  });
  props().setProperty('VERSION', String(d.v));
  try { CacheService.getScriptCache().put('datos-' + d.v, txt, 21600); } catch (e) {}
  return d;
}

function doGet(e) {
  const accion = (e && e.parameter && e.parameter.accion) || 'leer';
  if (accion === 'version') return out({ ok: true, v: version() });
  const d = leer();
  return out({ ok: true, v: version(), nodos: d.nodos });
}

// ---------- Escritura (con clave) ----------
function doPost(e) {
  let b;
  try { b = JSON.parse(e.postData.contents); } catch (err) { return out({ ok: false, error: 'formato' }); }
  const guardada = props().getProperty('CLAVE_HASH');
  const valida = !!guardada && !!b.clave && hash(String(b.clave)) === guardada;
  if (b.accion === 'comprobar') return out({ ok: true, valida: valida });
  if (!valida) return out({ ok: false, error: 'clave' });

  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const d = leer();
    let id = null;
    if (b.accion === 'crear') id = crear(d, b.padre, b.tipo, b.datos, b.pos);
    else if (b.accion === 'editar') editar(d, b.id, b.cambios);
    else if (b.accion === 'borrar') borrar(d, b.id);
    else if (b.accion === 'intercambiar') intercambiar(d, b.a, b.b);
    else if (b.accion === 'foto') id = foto(d, b);
    else return out({ ok: false, error: 'accion' });
    const g = guardar(d);
    return out({ ok: true, v: g.v, id: id, nodos: g.nodos });
  } catch (err) {
    return out({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

function crear(d, padre, tipo, datos, pos) {
  if (TIPOS.indexOf(tipo) < 0) throw new Error('Tipo desconocido');
  if (padre && !d.nodos.some(n => n.id === padre)) throw new Error('Ya no existe donde querías añadirlo');
  if (pos === undefined || pos === null) {
    pos = d.nodos.filter(n => (n.padre || null) === (padre || null) && n.tipo === tipo)
      .reduce((m, n) => Math.max(m, n.pos), 0) + 1;
  }
  const id = Utilities.getUuid();
  d.nodos.push({ id: id, padre: padre || null, tipo: tipo, pos: pos, datos: limpio(datos) });
  return id;
}

function editar(d, id, cambios) {
  const n = d.nodos.find(x => x.id === id);
  if (!n) throw new Error('Ya no existe');
  n.datos = limpio(Object.assign({}, n.datos, cambios || {}));
}

function borrar(d, id) {
  const quitar = new Set([id]);
  let crece = true;
  while (crece) {
    crece = false;
    d.nodos.forEach(n => { if (n.padre && quitar.has(n.padre) && !quitar.has(n.id)) { quitar.add(n.id); crece = true; } });
  }
  d.nodos.filter(n => quitar.has(n.id) && n.tipo === 'foto' && n.datos.file).forEach(n => {
    try {
      drive('patch', DRIVE + '/' + n.datos.file, { contentType: 'application/json', payload: JSON.stringify({ trashed: true }) });
    } catch (e) {}
  });
  d.nodos = d.nodos.filter(n => !quitar.has(n.id));
}

function intercambiar(d, a, b) {
  const na = d.nodos.find(x => x.id === a), nb = d.nodos.find(x => x.id === b);
  if (!na || !nb) throw new Error('Ya no existe');
  const p = na.pos; na.pos = nb.pos; nb.pos = p;
}

function foto(d, b) {
  const cambio = d.nodos.find(x => x.id === b.padre);
  if (!cambio || cambio.tipo !== 'cambio') throw new Error('Ese cambio ya no existe');
  const bytes = Utilities.base64Decode(b.b64);
  if (bytes.length > 8 * 1024 * 1024) throw new Error('Foto demasiado grande');
  const nombre = (cambio.datos.title || 'cambio') + ' · ' +
    Utilities.formatDate(new Date(), 'Europe/Madrid', 'yyyy-MM-dd HH.mm.ss') + '.jpg';
  const fileId = subirArchivo({ name: nombre, parents: [props().getProperty('FOLDER_ID')], mimeType: 'image/jpeg' }, bytes, 'image/jpeg');
  // Solo esta foto se puede ver con su enlace; el resto de tu Drive no se toca
  drive('post', DRIVE + '/' + fileId + '/permissions', {
    contentType: 'application/json', payload: JSON.stringify({ role: 'reader', type: 'anyone' }),
  });
  return crear(d, b.padre, 'foto', { file: fileId, w: b.w, h: b.h });
}

// ---------- Carga inicial del guion ----------
const CARGA_INICIAL = [
 {
  "id": "6d658a3b-30ca-41ba-ab60-718b70ee6e98",
  "padre": null,
  "tipo": "meta",
  "pos": 0,
  "datos": {
   "eyebrow": "Taller de Teatro · Valverde del Camino",
   "lede": "Guion técnico de tramoya. Orden de función, música y montaje por actos, con las correcciones de la hoja de regiduría y de dirección. Marca las casillas mientras montas: se guardan solo en tu móvil.",
   "nota": "* La hoja escribe «04» con doble prima para La tarara, a diferencia de los minutos del resto de cambios. Se mantiene esa lectura (segundos) sin convertirla a cuatro minutos. Los tiempos son los de la hoja, no tiempos de movimiento calculados."
  }
 },
 {
  "id": "1ef4a9bd-13cf-42a9-9f18-33852b160fc4",
  "padre": null,
  "tipo": "ficha",
  "pos": 1,
  "datos": {
   "label": "Acto 1",
   "title": "Duelo",
   "time": "28 min",
   "nav": "1 Duelo"
  }
 },
 {
  "id": "30462e28-b6c8-4cb2-af73-a09ca7235a04",
  "padre": "1ef4a9bd-13cf-42a9-9f18-33852b160fc4",
  "tipo": "bloque",
  "pos": 1,
  "datos": {
   "h": "Montaje"
  }
 },
 {
  "id": "caec83f1-43d1-4c82-a23c-2f9f0a150d1e",
  "padre": "30462e28-b6c8-4cb2-af73-a09ca7235a04",
  "tipo": "tarea",
  "pos": 1,
  "datos": {
   "t": "Colocar las 15 sillas blancas: 9 tras la tela negra y 6 apiladas en el centro, con una fácil de retirar."
  }
 },
 {
  "id": "41621fdb-e2e4-4d91-b799-56540122ffad",
  "padre": "30462e28-b6c8-4cb2-af73-a09ca7235a04",
  "tipo": "tarea",
  "pos": 2,
  "datos": {
   "t": "Colocar las 3 plataformas."
  }
 },
 {
  "id": "67f13b1d-a18a-47cc-8d32-55edf4ebfd66",
  "padre": "30462e28-b6c8-4cb2-af73-a09ca7235a04",
  "tipo": "tarea",
  "pos": 3,
  "datos": {
   "t": "Colocar el sombrero gris en el perchero y la chaqueta en el galán de noche."
  }
 },
 {
  "id": "2f1ac91f-c5b3-4dff-a6f1-d95c19fb177f",
  "padre": "30462e28-b6c8-4cb2-af73-a09ca7235a04",
  "tipo": "tarea",
  "pos": 4,
  "datos": {
   "t": "Guardar las telas dentro del baúl. Colocar las botas delante del baúl."
  }
 },
 {
  "id": "88efdf63-270a-42e5-88c6-ff09cff21400",
  "padre": "30462e28-b6c8-4cb2-af73-a09ca7235a04",
  "tipo": "tarea",
  "pos": 5,
  "datos": {
   "t": "Dejar los encajes en el lateral."
  }
 },
 {
  "id": "2054e675-785b-45a5-b426-00b3637c680a",
  "padre": "30462e28-b6c8-4cb2-af73-a09ca7235a04",
  "tipo": "tarea",
  "pos": 6,
  "datos": {
   "t": "Cubo y avíos limpieza criada"
  }
 },
 {
  "id": "147dc21a-8ece-4107-8cef-bf82424a0f2c",
  "padre": "30462e28-b6c8-4cb2-af73-a09ca7235a04",
  "tipo": "tarea",
  "pos": 7,
  "datos": {
   "t": "Bajo tercera silla empezando por la izquierda lleva canasto pequeño vacío"
  }
 },
 {
  "id": "de38e235-bd75-480f-a954-5453ae9c4f61",
  "padre": "30462e28-b6c8-4cb2-af73-a09ca7235a04",
  "tipo": "tarea",
  "pos": 8,
  "datos": {
   "t": "Silla gris junto al baúl cejada"
  }
 },
 {
  "id": "3fef625d-515f-4ba5-9ad7-61f1804233b3",
  "padre": "1ef4a9bd-13cf-42a9-9f18-33852b160fc4",
  "tipo": "bloque",
  "pos": 2,
  "datos": {
   "h": "Referencias de escena",
   "escena": "Abanicos; maltrato a Angustias; «Suave dulzarrona»; Bernarda / Poncia; Martirio / Amelia / Magdalena; entra Adela; María Josefa."
  }
 },
 {
  "id": "7c712c20-b7e8-4dc1-9192-16c47bb910ee",
  "padre": "3fef625d-515f-4ba5-9ad7-61f1804233b3",
  "tipo": "lanz",
  "pos": 1,
  "datos": {
   "t": "Campanas"
  }
 },
 {
  "id": "32e05f64-3a3e-493a-bc8b-aacdab34a42d",
  "padre": "3fef625d-515f-4ba5-9ad7-61f1804233b3",
  "tipo": "lanz",
  "pos": 2,
  "datos": {
   "t": "Golpes"
  }
 },
 {
  "id": "a218c9ef-4a51-49ba-b2e4-4702f544c60d",
  "padre": "3fef625d-515f-4ba5-9ad7-61f1804233b3",
  "tipo": "lanz",
  "pos": 3,
  "datos": {
   "t": "Abaniqueo"
  }
 },
 {
  "id": "bb09d2f7-1d9f-45cf-9655-a8579b1d5fb7",
  "padre": "3fef625d-515f-4ba5-9ad7-61f1804233b3",
  "tipo": "lanz",
  "pos": 4,
  "datos": {
   "t": "Se cae el cubo"
  }
 },
 {
  "id": "43f91dcd-0eef-4e65-86c6-8e206e187794",
  "padre": "1ef4a9bd-13cf-42a9-9f18-33852b160fc4",
  "tipo": "cambio",
  "pos": 100,
  "datos": {
   "kind": "Cambio de tramoya",
   "title": "La tarara",
   "time": "04 min",
   "keep": "plataformas, tela negra y las 6 sillas del centro."
  }
 },
 {
  "id": "e54e169f-cc39-4e3a-b33f-8b5373ef71eb",
  "padre": "43f91dcd-0eef-4e65-86c6-8e206e187794",
  "tipo": "tarea",
  "pos": 1,
  "datos": {
   "t": "Retirar las 9 sillas de detrás de la tela negra. Cambiar 1 blanca del centro por la gris."
  }
 },
 {
  "id": "b6ea6a7d-484a-4aab-9078-52841614a3ba",
  "padre": "43f91dcd-0eef-4e65-86c6-8e206e187794",
  "tipo": "tarea",
  "pos": 2,
  "datos": {
   "t": "Retirar perchero con sombrero, galán con chaqueta, baúl con telas y botas."
  }
 },
 {
  "id": "b6bc4a38-dda2-4d69-8c0f-c97477b007c8",
  "padre": "43f91dcd-0eef-4e65-86c6-8e206e187794",
  "tipo": "tarea",
  "pos": 3,
  "datos": {
   "t": "Dejar preparado el montaje del acto 2."
  }
 },
 {
  "id": "d2785d8a-3d2b-43cb-91c3-dc007726216b",
  "padre": null,
  "tipo": "ficha",
  "pos": 2,
  "datos": {
   "label": "Acto 2",
   "title": "Cosen",
   "time": "15 min",
   "nav": "2 Cosen"
  }
 },
 {
  "id": "c5230525-5b25-40ee-92ad-c1892ab30764",
  "padre": "d2785d8a-3d2b-43cb-91c3-dc007726216b",
  "tipo": "bloque",
  "pos": 1,
  "datos": {
   "h": "Montaje al inicio del acto"
  }
 },
 {
  "id": "33e062b8-e9a5-4b24-a11b-cbc80c61c827",
  "padre": "c5230525-5b25-40ee-92ad-c1892ab30764",
  "tipo": "tarea",
  "pos": 1,
  "datos": {
   "t": "Permanecen las plataformas y la tela negra."
  }
 },
 {
  "id": "9599c1fa-0e1c-4860-852b-e1246ce2acba",
  "padre": "c5230525-5b25-40ee-92ad-c1892ab30764",
  "tipo": "tarea",
  "pos": 2,
  "datos": {
   "t": "Usar las sillas que quedan en el centro, cambiando 1 blanca por la gris: 5 blancas en semicírculo y la sexta gris alejada."
  }
 },
 {
  "id": "8ae17c70-b9e9-418e-afbe-d2816f70a34c",
  "padre": "c5230525-5b25-40ee-92ad-c1892ab30764",
  "tipo": "tarea",
  "pos": 3,
  "datos": {
   "t": "Colocar la cesta con encajes en un lateral (hay que decidir cuál)."
  }
 },
 {
  "id": "a9a136c6-9220-4934-8ff1-aedc4df94580",
  "padre": "c5230525-5b25-40ee-92ad-c1892ab30764",
  "tipo": "tarea",
  "pos": 4,
  "datos": {
   "t": "El lebrillo, la jarra y el taburete están en el escenario desde el principio del acto."
  }
 },
 {
  "id": "42d7496b-677c-4175-8b8f-96c50b8d430e",
  "padre": "c5230525-5b25-40ee-92ad-c1892ab30764",
  "tipo": "tarea",
  "pos": 5,
  "datos": {
   "t": "Retirar todos los demás elementos del acto 1."
  }
 },
 {
  "id": "d512178e-921c-4d32-8964-b2b21be002aa",
  "padre": "d2785d8a-3d2b-43cb-91c3-dc007726216b",
  "tipo": "bloque",
  "pos": 2,
  "datos": {
   "h": "Referencias de escena",
   "music": "Anda jaleo",
   "escena": "Todas; Poncia / Adela / Martirio."
  }
 },
 {
  "id": "14867148-bb87-41b1-bf75-69a0e882c558",
  "padre": "d512178e-921c-4d32-8964-b2b21be002aa",
  "tipo": "lanz",
  "pos": 1,
  "datos": {
   "t": "Almirez"
  }
 },
 {
  "id": "87967930-e22d-473f-87b5-bcb125ea8024",
  "padre": "d512178e-921c-4d32-8964-b2b21be002aa",
  "tipo": "lanz",
  "pos": 2,
  "datos": {
   "t": "Botella de anís"
  }
 },
 {
  "id": "a6d24bed-daa3-4ad0-88c2-8b74f8486af1",
  "padre": "d512178e-921c-4d32-8964-b2b21be002aa",
  "tipo": "lanz",
  "pos": 3,
  "datos": {
   "t": "Pandereta"
  }
 },
 {
  "id": "031c594a-84ab-499d-af1e-f04d9d6c029b",
  "padre": "d512178e-921c-4d32-8964-b2b21be002aa",
  "tipo": "lanz",
  "pos": 4,
  "datos": {
   "t": "Cascabeles"
  }
 },
 {
  "id": "9fe616d3-7ea0-4c42-bf60-47482d9f4570",
  "padre": "d2785d8a-3d2b-43cb-91c3-dc007726216b",
  "tipo": "cambio",
  "pos": 100,
  "datos": {
   "kind": "Telón y descanso",
   "title": "Cambio de montaje",
   "keep": "las pasarelas."
  }
 },
 {
  "id": "24e584a4-22e5-45fc-b3bb-17b63d8903e2",
  "padre": "9fe616d3-7ea0-4c42-bf60-47482d9f4570",
  "tipo": "tarea",
  "pos": 1,
  "datos": {
   "t": "Retirar las sillas del acto 2, cesta con encajes, lebrillo, jarra y taburete."
  }
 },
 {
  "id": "3acc4c43-7427-4440-aaa0-835050db20c9",
  "padre": "9fe616d3-7ea0-4c42-bf60-47482d9f4570",
  "tipo": "tarea",
  "pos": 2,
  "datos": {
   "t": "Retirar la tela negra y recoger almirez, botella de anís, pandereta y cascabeles."
  }
 },
 {
  "id": "ce1d90b9-9d6c-4d96-a407-e778346b3a07",
  "padre": "9fe616d3-7ea0-4c42-bf60-47482d9f4570",
  "tipo": "tarea",
  "pos": 3,
  "datos": {
   "t": "Dejar únicamente el montaje común de los actos 3 y 4."
  }
 },
 {
  "id": "2683c3f2-47bc-42ff-bdce-0cdc250f82b7",
  "padre": null,
  "tipo": "ficha",
  "pos": 3,
  "datos": {
   "label": "Actos 3 y 4 · mismo montaje",
   "title": "Las rejas / El retrato",
   "time": "4 + 14 min",
   "nav": "3–4 Rejas / Retrato"
  }
 },
 {
  "id": "ceba7c89-cb7a-4f85-841e-0b82bdc87d68",
  "padre": "2683c3f2-47bc-42ff-bdce-0cdc250f82b7",
  "tipo": "bloque",
  "pos": 1,
  "datos": {
   "h": "Montaje de ambos actos"
  }
 },
 {
  "id": "a8cc5bff-4c96-42f7-8cdb-5c51ce971aff",
  "padre": "ceba7c89-cb7a-4f85-841e-0b82bdc87d68",
  "tipo": "tarea",
  "pos": 1,
  "datos": {
   "t": "Permanecen las pasarelas."
  }
 },
 {
  "id": "812b575c-a126-4fbd-9852-8f4e00d5ba7f",
  "padre": "ceba7c89-cb7a-4f85-841e-0b82bdc87d68",
  "tipo": "tarea",
  "pos": 2,
  "datos": {
   "t": "Colocar las 2 rejas y las 2 camas."
  }
 },
 {
  "id": "81b41f43-b5d5-4bd4-a7b7-d421b397841d",
  "padre": "ceba7c89-cb7a-4f85-841e-0b82bdc87d68",
  "tipo": "tarea",
  "pos": 3,
  "datos": {
   "t": "Colocar 2 sillas, una delante de cada reja, enfrentadas."
  }
 },
 {
  "id": "13364718-94b9-4add-861a-435281d402d8",
  "padre": "ceba7c89-cb7a-4f85-841e-0b82bdc87d68",
  "tipo": "tarea",
  "pos": 4,
  "datos": {
   "t": "Tener los abanicos a mano para la escena 20 del texto."
  }
 },
 {
  "id": "c57b6731-299c-4048-80ac-eda87b4df59b",
  "padre": "ceba7c89-cb7a-4f85-841e-0b82bdc87d68",
  "tipo": "tarea",
  "pos": 5,
  "datos": {
   "t": "Retirar todos los demás elementos del espacio de juego."
  }
 },
 {
  "id": "174444c0-1c90-42a5-8b3f-ce405022d6b1",
  "padre": "2683c3f2-47bc-42ff-bdce-0cdc250f82b7",
  "tipo": "bloque",
  "pos": 2,
  "datos": {
   "h": "Acto 3 · Las rejas · 4 min",
   "music": "Herida de amor"
  }
 },
 {
  "id": "fd733a19-461c-4f5e-889d-2869686881d2",
  "padre": "2683c3f2-47bc-42ff-bdce-0cdc250f82b7",
  "tipo": "bloque",
  "pos": 3,
  "datos": {
   "h": "Acto 4 · El retrato · 14 min",
   "escena": "Martirio / Amelia; entra Bernarda; los velos; maltrato a Martirio; Bernarda / Poncia; cotilleo."
  }
 },
 {
  "id": "0e0e6288-e743-4963-b964-3ad64d542429",
  "padre": "2683c3f2-47bc-42ff-bdce-0cdc250f82b7",
  "tipo": "cambio",
  "pos": 100,
  "datos": {
   "kind": "Cambio de tramoya",
   "title": "Nana del caballo grande (El lagarto)",
   "time": "4 min"
  }
 },
 {
  "id": "7c7b4461-3d57-4ff7-9d1d-6009583f63ba",
  "padre": "0e0e6288-e743-4963-b964-3ad64d542429",
  "tipo": "tarea",
  "pos": 1,
  "datos": {
   "t": "Retirar las 2 rejas y las 2 camas. Recoger los abanicos."
  }
 },
 {
  "id": "4dedbcba-4c41-49b5-96e4-3a8258b076d8",
  "padre": "0e0e6288-e743-4963-b964-3ad64d542429",
  "tipo": "tarea",
  "pos": 2,
  "datos": {
   "t": "Montar la cena con la mesa, su ajuar, el ventanal y las sillas."
  }
 },
 {
  "id": "f461f711-50ae-45ad-9739-9ada58577bb3",
  "padre": null,
  "tipo": "ficha",
  "pos": 4,
  "datos": {
   "label": "Acto 5",
   "title": "Cena",
   "time": "11 min",
   "nav": "5 Cena"
  }
 },
 {
  "id": "cabfc4e3-cc9c-45d5-8e22-686b3a731194",
  "padre": "f461f711-50ae-45ad-9739-9ada58577bb3",
  "tipo": "bloque",
  "pos": 1,
  "datos": {
   "h": "Montaje",
   "count": "Recuento: 6 sillas de la mesa + 1 silla gris extra = 7 sillas"
  }
 },
 {
  "id": "f4939c89-53e1-440a-8d8e-06b493190a1d",
  "padre": "cabfc4e3-cc9c-45d5-8e22-686b3a731194",
  "tipo": "tarea",
  "pos": 1,
  "datos": {
   "t": "Colocar la mesa con todo su ajuar, según las notas de montaje."
  }
 },
 {
  "id": "e11f440c-c12f-4e1f-8743-274a64eef46b",
  "padre": "cabfc4e3-cc9c-45d5-8e22-686b3a731194",
  "tipo": "tarea",
  "pos": 2,
  "datos": {
   "t": "Colocar el ventanal indicado en la hoja."
  }
 },
 {
  "id": "85427753-9230-45e6-acb3-be402c1aaa83",
  "padre": "cabfc4e3-cc9c-45d5-8e22-686b3a731194",
  "tipo": "tarea",
  "pos": 3,
  "datos": {
   "t": "Colocar 6 sillas en la mesa: 4 enfrente y 2 que presiden."
  }
 },
 {
  "id": "b1c0181d-e325-4f15-93f7-cd261e19d9c1",
  "padre": "cabfc4e3-cc9c-45d5-8e22-686b3a731194",
  "tipo": "tarea",
  "pos": 4,
  "datos": {
   "t": "Añadir la silla gris extra: mirando de frente el escenario, a la derecha y un poco más cerca del público que la mesa."
  }
 },
 {
  "id": "a9d14212-19f3-4768-bbbc-92eef2f0d145",
  "padre": "cabfc4e3-cc9c-45d5-8e22-686b3a731194",
  "tipo": "tarea",
  "pos": 5,
  "datos": {
   "t": "Bernarda se sienta en la mesa, no en la silla gris. Su sitio es el segundo por la derecha, mirando de frente al público"
  }
 },
 {
  "id": "fff242d7-62a8-4602-bae8-683aac9fcd3c",
  "padre": "cabfc4e3-cc9c-45d5-8e22-686b3a731194",
  "tipo": "tarea",
  "pos": 6,
  "datos": {
   "t": "La mesa está servida. Están en los postres ya"
  }
 },
 {
  "id": "3fec0f1d-a92e-41cb-bb04-be4056f66e99",
  "padre": "f461f711-50ae-45ad-9739-9ada58577bb3",
  "tipo": "bloque",
  "pos": 2,
  "datos": {
   "h": "Referencias de escena",
   "escena": "«Estética Leonardo da Vinci»; Poncia / Criada."
  }
 },
 {
  "id": "39a31ceb-758e-4b38-8be2-1a8feece84d5",
  "padre": "f461f711-50ae-45ad-9739-9ada58577bb3",
  "tipo": "cambio",
  "pos": 100,
  "datos": {
   "kind": "Cambio de tramoya",
   "title": "Romance de la luna luna",
   "time": "4 min"
  }
 },
 {
  "id": "db3b4881-b42c-4f99-b003-0b2c23ebb180",
  "padre": "39a31ceb-758e-4b38-8be2-1a8feece84d5",
  "tipo": "tarea",
  "pos": 1,
  "datos": {
   "t": "Recoger todo el ajuar de la mesa."
  }
 },
 {
  "id": "3d9ddfc6-e6a1-482c-bc3e-bd821bc00285",
  "padre": "39a31ceb-758e-4b38-8be2-1a8feece84d5",
  "tipo": "tarea",
  "pos": 2,
  "datos": {
   "t": "Retirar las 6 sillas de la mesa y la silla gris extra."
  }
 },
 {
  "id": "c566b77e-d56e-4672-8592-bf6ccdc5e6bb",
  "padre": "39a31ceb-758e-4b38-8be2-1a8feece84d5",
  "tipo": "tarea",
  "pos": 3,
  "datos": {
   "t": "Retirar la mesa y el ventanal."
  }
 },
 {
  "id": "fff0933c-e7d9-4aa6-a6c7-01b27a5730dd",
  "padre": "39a31ceb-758e-4b38-8be2-1a8feece84d5",
  "tipo": "tarea",
  "pos": 4,
  "datos": {
   "t": "Retirar cualquier otro elemento de atrezzo."
  }
 },
 {
  "id": "3965aaa4-be69-4126-b67f-36b22a1cce15",
  "padre": null,
  "tipo": "ficha",
  "pos": 5,
  "datos": {
   "label": "Actos 6, 7 y 8",
   "title": "Disparo, coreografía y saludo",
   "time": "15 + 5 min",
   "nav": "6–8 Final"
  }
 },
 {
  "id": "dc1a49db-e61d-40f6-9033-99dfffaaa4fb",
  "padre": "3965aaa4-be69-4126-b67f-36b22a1cce15",
  "tipo": "bloque",
  "pos": 1,
  "datos": {
   "h": "Acto 6 · Disparo · 15 min",
   "text": "Montaje: sin atrezzo y sin banco.",
   "escena": "María Josefa; Martirio / Adela."
  }
 },
 {
  "id": "d1ba8814-62c8-40e5-871f-b8cba5c1470f",
  "padre": "dc1a49db-e61d-40f6-9033-99dfffaaa4fb",
  "tipo": "tarea",
  "pos": 1,
  "datos": {
   "t": "Escopeta preparada para Bernarda"
  }
 },
 {
  "id": "9efaebeb-dffe-4287-b906-f9ed918adf33",
  "padre": "dc1a49db-e61d-40f6-9033-99dfffaaa4fb",
  "tipo": "lanz",
  "pos": 1,
  "datos": {
   "t": "Disparo"
  }
 },
 {
  "id": "c771b84a-28b4-4fdf-a21e-b5f373daf2ba",
  "padre": "3965aaa4-be69-4126-b67f-36b22a1cce15",
  "tipo": "bloque",
  "pos": 2,
  "datos": {
   "h": "Acto 7 · Coreografía · 5 min",
   "music": "Verde que te quiero verde"
  }
 },
 {
  "id": "abe85029-9fa0-4407-9997-892664754c53",
  "padre": "c771b84a-28b4-4fdf-a21e-b5f373daf2ba",
  "tipo": "tarea",
  "pos": 1,
  "datos": {
   "t": "Colocar el caballo para este acto."
  }
 },
 {
  "id": "c40d1042-71d7-49a4-8103-dced0cf4a732",
  "padre": "c771b84a-28b4-4fdf-a21e-b5f373daf2ba",
  "tipo": "tarea",
  "pos": 2,
  "datos": {
   "t": "Retirar el caballo al finalizar el acto."
  }
 },
 {
  "id": "584f45f1-381d-462d-b008-bc745329ad0b",
  "padre": "3965aaa4-be69-4126-b67f-36b22a1cce15",
  "tipo": "bloque",
  "pos": 3,
  "datos": {
   "h": "Acto 8 · Telón y saludo",
   "text": "Montaje: no hay atrezzo.",
   "music": "La leyenda del viento"
  }
 },
 {
  "id": "cbadd6e2-d5f1-4e2b-87f8-a443fa602eab",
  "padre": null,
  "tipo": "orden",
  "pos": 1,
  "datos": {
   "tag": "1º",
   "what": "Duelo",
   "time": "28 min",
   "to": "1ef4a9bd-13cf-42a9-9f18-33852b160fc4"
  }
 },
 {
  "id": "f32bd5d5-1d39-451e-aebf-3ae325292be0",
  "padre": null,
  "tipo": "orden",
  "pos": 2,
  "datos": {
   "tag": "Tramoya",
   "what": "La tarara",
   "time": "04 min",
   "to": "43f91dcd-0eef-4e65-86c6-8e206e187794",
   "chg": true
  }
 },
 {
  "id": "961173a8-1bde-435b-a9a9-ed160e222491",
  "padre": null,
  "tipo": "orden",
  "pos": 3,
  "datos": {
   "tag": "2º",
   "what": "Cosen · Anda jaleo",
   "time": "15 min",
   "to": "d2785d8a-3d2b-43cb-91c3-dc007726216b"
  }
 },
 {
  "id": "5988219b-2a6e-4378-9288-1c40892d3c82",
  "padre": null,
  "tipo": "orden",
  "pos": 4,
  "datos": {
   "tag": "Descanso",
   "what": "Telón y descanso",
   "to": "9fe616d3-7ea0-4c42-bf60-47482d9f4570",
   "chg": true
  }
 },
 {
  "id": "06a3ae98-3589-4532-af9b-9203bae7a430",
  "padre": null,
  "tipo": "orden",
  "pos": 5,
  "datos": {
   "tag": "3º",
   "what": "Las rejas · Herida de amor",
   "time": "4 min",
   "to": "2683c3f2-47bc-42ff-bdce-0cdc250f82b7"
  }
 },
 {
  "id": "57d6b7b9-5395-4b67-8b04-ad4a61530a16",
  "padre": null,
  "tipo": "orden",
  "pos": 6,
  "datos": {
   "tag": "4º",
   "what": "El retrato",
   "time": "14 min",
   "to": "2683c3f2-47bc-42ff-bdce-0cdc250f82b7"
  }
 },
 {
  "id": "a04bf5d3-d1ee-4da8-a114-9d47c8590895",
  "padre": null,
  "tipo": "orden",
  "pos": 7,
  "datos": {
   "tag": "Tramoya",
   "what": "Nana del caballo grande (El lagarto)",
   "time": "4 min",
   "to": "0e0e6288-e743-4963-b964-3ad64d542429",
   "chg": true
  }
 },
 {
  "id": "d83c765e-36c2-4d35-a40c-33e5b676e99c",
  "padre": null,
  "tipo": "orden",
  "pos": 8,
  "datos": {
   "tag": "5º",
   "what": "Cena",
   "time": "11 min",
   "to": "f461f711-50ae-45ad-9739-9ada58577bb3"
  }
 },
 {
  "id": "6cbdad54-bea0-49eb-8fca-cde3178cedbf",
  "padre": null,
  "tipo": "orden",
  "pos": 9,
  "datos": {
   "tag": "Tramoya",
   "what": "Romance de la luna luna",
   "time": "4 min",
   "to": "39a31ceb-758e-4b38-8be2-1a8feece84d5",
   "chg": true
  }
 },
 {
  "id": "8e6500ef-54e3-40f5-847a-f548befe0193",
  "padre": null,
  "tipo": "orden",
  "pos": 10,
  "datos": {
   "tag": "6º",
   "what": "Disparo",
   "time": "15 min",
   "to": "3965aaa4-be69-4126-b67f-36b22a1cce15"
  }
 },
 {
  "id": "8cbfafec-75fc-44bc-9724-724da3e71c57",
  "padre": null,
  "tipo": "orden",
  "pos": 11,
  "datos": {
   "tag": "7º",
   "what": "Coreografía · Verde que te quiero verde",
   "time": "5 min",
   "to": "3965aaa4-be69-4126-b67f-36b22a1cce15"
  }
 },
 {
  "id": "b870c955-7190-44bb-813c-c97eb33a6c2d",
  "padre": null,
  "tipo": "orden",
  "pos": 12,
  "datos": {
   "tag": "8º",
   "what": "Telón y saludo · La leyenda del viento",
   "to": "3965aaa4-be69-4126-b67f-36b22a1cce15"
  }
 }
];

// ---------- Mantenimiento (se ejecuta a mano desde el editor) ----------
// 2026-12-02: los lanzamientos no corresponden a tramoya y se quitan todos;
// la canción final (telón y saludo) pasa a ser «La tarara».
function ajustes20261202() {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const d = leer();
    const antes = d.nodos.length;
    d.nodos = d.nodos.filter(n => n.tipo !== 'lanz');
    let canciones = 0;
    d.nodos.forEach(n => {
      ['what', 'music'].forEach(k => {
        if (typeof n.datos[k] === 'string' && n.datos[k].indexOf('La leyenda del viento') >= 0) {
          n.datos[k] = n.datos[k].replace('La leyenda del viento', 'La tarara');
          canciones++;
        }
      });
    });
    guardar(d);
    Logger.log('Lanzamientos quitados: ' + (antes - d.nodos.length) + ' · Textos cambiados a «La tarara»: ' + canciones);
  } finally {
    lock.releaseLock();
  }
}

// 2026-12-06: apartado «Reparto» de tramoyistas por laterales y fuera la tarea sobrante
// de los lanzamientos (almirez, anís, pandereta y cascabeles).
const REPARTO_20261206 = [
  ['Equipos', '', [
    'Lado derecho: Marcos (jefe de lado), Rocío y Javier',
    'Lado izquierdo: Elena (jefa de lado), Luisa y Cristina',
    'Cuando Elena no está, Luisa hace de jefa del lado izquierdo',
    'Derecha e izquierda, vistas desde el público. Lo que esté más pegado a un lado sale por ese lado',
    'Javier (Pepe el Romano) no está en el cambio del acto 2 al 3 ni en el Romance de la luna luna. Elena tampoco está en el Romance',
  ]],
  ['Montaje previo · antes de empezar · los 6', '', [
    'Todos: las 3 plataformas y las 6 sillas desordenadas del centro',
    'Lado derecho: las 4 sillas del fondo de la derecha y la central',
    'Lado izquierdo: las 4 sillas del fondo de la izquierda, el baúl con las telas, el galán con la chaqueta, el perchero con el sombrero, las botas, la silla gris junto al baúl, y el cubo y los avíos de la criada',
  ]],
  ['La tarara · del acto 1 al 2 · 4 min · los 6', 'Las 9 sillas del fondo se quedan: salen en el cambio siguiente.', [
    'Marcos: lebrillo, jarra y taburete al escenario',
    'Rocío: semicírculo con Luisa con 5 de las 6 sillas del centro; la sexta, un poco retirada en la esquina derecha',
    'Rocío: cesta pequeña con encajes al lateral derecho',
    'Javier: fuera el cubo y los avíos de la criada',
    'Luisa: saca las 2 cestas del baúl (sábanas, costurero y abanicos) y las deja delante de las sillas; después, semicírculo con Rocío',
    'Elena y Cristina: fuera el baúl, en cuanto Luisa saque las cestas',
    'Elena: fuera la silla gris y las botas',
    'Cristina: fuera el galán con la chaqueta y el perchero con el sombrero',
  ]],
  ['Del acto 2 al 3 · sin Javier', 'Sin telón y con el público en la sala: todo con calma y en silencio.', [
    'Marcos: fuera las 4 sillas del fondo de la derecha y la central',
    'Rocío: fuera las sillas del semicírculo de la derecha y la de la esquina; deja una para ponerla delante de la reja derecha',
    'Marcos y Rocío: fuera el lebrillo, la jarra, el taburete y la cesta de encajes',
    'Marcos y Rocío: montan la reja y la cama derechas, con su silla delante de la reja',
    'Elena: fuera las 4 sillas del fondo de la izquierda',
    'Luisa y Cristina: fuera las sillas del semicírculo de la izquierda y las 2 cestas; dejan una silla para la reja izquierda',
    'Elena, Luisa y Cristina: montan la reja y la cama izquierdas, con su silla enfrentada a la de la derecha',
    'Luisa: abanicos a mano en el lateral para la escena 20',
  ]],
  ['Durante el acto 4 · preparar entre bastidores', '', [
    'Mesa de la cena ya montada con todo su ajuar, lista para entrar rodando',
    'Silla de Bernarda con su alza, preparada',
    'Piedra de la olla: encenderla justo antes del cambio',
  ]],
  ['Nana del caballo grande · del acto 4 al 5 · 4 min · los 6', '', [
    'Marcos y Javier: fuera la reja y la cama derechas',
    'Elena y Cristina: fuera la reja y la cama izquierdas',
    'Elena y Cristina: desatornillan el cabecero de una cama para tenerlo listo antes del acto 5 (sale en el último acto). Con la música y sin herramientas eléctricas',
    'Marcos y Javier: entran la mesa rodando, ya montada',
    'Luisa: recoge los abanicos y mete el ventanal',
    'Rocío: la silla que preside por la derecha, las 2 de la derecha de la fila de 4 y la silla gris (a la derecha, un poco más cerca del público que la mesa)',
    'Luisa: la silla que preside por la izquierda y las 2 de la izquierda de la fila. La de Bernarda, con alza, es la segunda empezando por la izquierda (vista desde el público), sin contar la que preside',
  ]],
  ['Durante la cena · acto 5', '', [
    'Cristina: ayuda a Elena a preparar el caballo',
  ]],
  ['Romance de la luna luna · del acto 5 al 6 · 4 min · sin Elena ni Javier', 'La mesa sale entera, rodando, con todo encima.', [
    'Marcos y Rocío: fuera la mesa, rodando',
    'Rocío: fuera las sillas de la derecha y la silla gris',
    'Luisa: fuera las sillas de la izquierda, con la de Bernarda, y el ventanal',
    'Luisa y Cristina: banco al centro, sin cabecero',
    'Cristina: escopeta preparada para Bernarda',
    'Luisa: comprueba la paja en el vestido de Adela y hace la seña del lado izquierdo',
  ]],
  ['Acto 7 · coreografía de movimientos', '', [
    'Marcos y Cristina: colocan el caballo y lo retiran al terminar el acto, si no lo lleva Elena',
  ]],
  ['La seña de «listos»', '', [
    'Cada lado termina su lista y comprueba que no queda nada suyo en escena',
    'El jefe o la jefa de cada lado enciende una linterna pequeña con luz azul hacia el suelo, mirando al otro lateral',
    'Con los dos lados encendidos, quien da paso a las actrices les hace la señal (toque en el hombro o pulgar arriba). Nunca de palabra',
    'Si un lado no ha encendido, nadie sale, aunque la música esté acabando',
  ]],
  ['Ruido', '', [
    'Levantar siempre, nunca arrastrar. Sillas de una en una o de dos en dos, apoyando las cuatro patas a la vez',
    'Mover solo mientras suena la música del cambio. Durante las escenas, entre cajas solo se prepara lo que está lejos del escenario',
    'Calzado de suela blanda, ropa negra y nada que suene: llaves, pulseras, móvil en silencio y sin pantalla',
    'Idea, sabiendo que vamos tarde: fieltros en las patas de sillas, banco, taburete y bases de las rejas. Si no da tiempo, lo suplimos levantando y apoyando con cuidado',
  ]],
  ['Ensayos de esta semana', '', [
    'Martes 8: cambios a cámara lenta y cronometrados. Marcamos con cinta de carrocero dónde va cada cosa y confirmamos por qué lado sale',
    'Miércoles 9: cambios a velocidad real con su música. Una persona escucha desde el patio de butacas y apunta cada ruido',
    'Jueves 10: pasada completa como en la función, sin parar. Comprobamos que cada cambio cabe en su música y que la seña funciona en los dos lados',
  ]],
  ['Por confirmar el martes', '', [
    'Por qué lado salen el baúl, el galán, el perchero, el cubo de la criada, la mesa y el ventanal (aquí van por el lado que parece más cercano)',
    'En qué acto entra Javier: este reparto da por hecho que en el 3',
  ]],
];

function reparto20261206() {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const d = leer();
    if (d.nodos.some(n => n.tipo === 'ficha' && n.datos.reparto)) throw new Error('El apartado Reparto ya existe; no se duplica.');
    const antes = d.nodos.length;
    d.nodos = d.nodos.filter(n => !(n.tipo === 'tarea' && /almirez/i.test(n.datos.t || '')));
    const quitadas = antes - d.nodos.length;
    const minPos = d.nodos.filter(n => n.tipo === 'ficha' && !n.padre).reduce((m, n) => Math.min(m, n.pos), 1);
    const nuevo = (padre, tipo, pos, datos) => {
      const id = Utilities.getUuid();
      d.nodos.push({ id: id, padre: padre, tipo: tipo, pos: pos, datos: limpio(datos) });
      return id;
    };
    const ficha = nuevo(null, 'ficha', minPos - 1, { reparto: true, label: 'Tramoyistas', title: 'Reparto por laterales', nav: 'Reparto' });
    REPARTO_20261206.forEach(([h, text, lineas], i) => {
      const b = nuevo(ficha, 'bloque', i + 1, { h: h, text: text });
      lineas.forEach((t, j) => nuevo(b, 'tarea', j + 1, { t: t }));
    });
    guardar(d);
    Logger.log('Reparto creado con ' + REPARTO_20261206.length + ' apartados · tareas sobrantes quitadas: ' + quitadas);
  } finally {
    lock.releaseLock();
  }
}


// 2026-12-06 (b): equipos definitivos. Derecha: Marcos, Javier y Luisa. Izquierda: Elena, Rocío y Cristina.
// Javier entra en el acto 3 (confirmado). Sustituye el contenido del apartado Reparto.
const REPARTO_20261206B = [
  ['Equipos', '', [
    'Lado derecho: Marcos, Javier y Luisa',
    'Lado izquierdo: Elena, Rocío y Cristina',
    'Derecha e izquierda, vistas desde el público. Lo que esté más pegado a un lado sale por ese lado',
    'Javier (Pepe el Romano) entra en el acto 3: no está en el cambio del acto 2 al 3 ni en el Romance de la luna luna. Elena tampoco está en el Romance',
  ]],
  ['Montaje previo · antes de empezar · los 6', '', [
    'Todos: las 3 plataformas y las 6 sillas desordenadas del centro',
    'Lado derecho: las 4 sillas del fondo de la derecha y la central',
    'Lado izquierdo: las 4 sillas del fondo de la izquierda, el baúl con las telas, el galán con la chaqueta, el perchero con el sombrero, las botas, la silla gris junto al baúl, y el cubo y los avíos de la criada',
  ]],
  ['La tarara · del acto 1 al 2 · 4 min · los 6', 'Las 9 sillas del fondo se quedan: salen en el cambio siguiente.', [
    'Marcos: lebrillo, jarra y taburete al escenario',
    'Luisa: semicírculo con Rocío con 5 de las 6 sillas del centro; la sexta, un poco retirada en la esquina derecha',
    'Luisa: cesta pequeña con encajes al lateral derecho',
    'Javier: fuera el cubo y los avíos de la criada',
    'Rocío: saca las 2 cestas del baúl (sábanas, costurero y abanicos) y las deja delante de las sillas; después, semicírculo con Luisa',
    'Elena y Cristina: fuera el baúl, en cuanto Rocío saque las cestas',
    'Elena: fuera la silla gris y las botas',
    'Cristina: fuera el galán con la chaqueta y el perchero con el sombrero',
  ]],
  ['Del acto 2 al 3 · sin Javier', 'Sin telón y con el público en la sala: todo con calma y en silencio.', [
    'Marcos: fuera las 4 sillas del fondo de la derecha y la central',
    'Luisa: fuera las sillas del semicírculo de la derecha y la de la esquina; deja una para ponerla delante de la reja derecha',
    'Marcos y Luisa: fuera el lebrillo, la jarra, el taburete y la cesta de encajes',
    'Marcos y Luisa: montan la reja y la cama derechas, con su silla delante de la reja',
    'Elena: fuera las 4 sillas del fondo de la izquierda',
    'Rocío y Cristina: fuera las sillas del semicírculo de la izquierda y las 2 cestas; dejan una silla para la reja izquierda',
    'Elena, Rocío y Cristina: montan la reja y la cama izquierdas, con su silla enfrentada a la de la derecha',
    'Rocío: abanicos a mano en el lateral para la escena 20',
  ]],
  ['Durante el acto 4 · preparar entre bastidores', '', [
    'Mesa de la cena ya montada con todo su ajuar, lista para entrar rodando',
    'Silla de Bernarda con su alza, preparada',
    'Piedra de la olla: encenderla justo antes del cambio',
  ]],
  ['Nana del caballo grande · del acto 4 al 5 · 4 min · los 6', '', [
    'Marcos y Javier: fuera la reja y la cama derechas',
    'Elena y Cristina: fuera la reja y la cama izquierdas',
    'Elena y Cristina: desatornillan el cabecero de una cama para tenerlo listo antes del acto 5 (sale en el último acto). Con la música y sin herramientas eléctricas',
    'Marcos y Javier: entran la mesa rodando, ya montada',
    'Rocío: recoge los abanicos y mete el ventanal',
    'Luisa: la silla que preside por la derecha, las 2 de la derecha de la fila de 4 y la silla gris (a la derecha, un poco más cerca del público que la mesa)',
    'Rocío: la silla que preside por la izquierda y las 2 de la izquierda de la fila. La de Bernarda, con alza, es la segunda empezando por la izquierda (vista desde el público), sin contar la que preside',
  ]],
  ['Durante la cena · acto 5', '', [
    'Cristina: ayuda a Elena a preparar el caballo',
  ]],
  ['Romance de la luna luna · del acto 5 al 6 · 4 min · sin Elena ni Javier', 'La mesa sale entera, rodando, con todo encima.', [
    'Marcos y Luisa: fuera la mesa, rodando',
    'Luisa: fuera las sillas de la derecha y la silla gris',
    'Rocío: fuera las sillas de la izquierda, con la de Bernarda, y el ventanal',
    'Rocío y Cristina: banco al centro, sin cabecero',
    'Cristina: escopeta preparada para Bernarda',
    'Rocío: comprueba la paja en el vestido de Adela y hace la seña del lado izquierdo',
  ]],
  ['Acto 7 · coreografía de movimientos', '', [
    'Marcos y Cristina: colocan el caballo y lo retiran al terminar el acto, si no lo lleva Elena',
  ]],
  ['La seña de «listos»', '', [
    'Cada lado termina su lista y comprueba que no queda nada suyo en escena',
    'Marcos en la derecha y Elena en la izquierda (Rocío en el Romance) encienden una linterna pequeña con luz azul hacia el suelo, mirando al otro lateral',
    'Con los dos lados encendidos, quien da paso a las actrices les hace la señal (toque en el hombro o pulgar arriba). Nunca de palabra',
    'Si un lado no ha encendido, nadie sale, aunque la música esté acabando',
  ]],
  ['Ruido', '', [
    'Levantar siempre, nunca arrastrar. Sillas de una en una o de dos en dos, apoyando las cuatro patas a la vez',
    'Mover solo mientras suena la música del cambio. Durante las escenas, entre cajas solo se prepara lo que está lejos del escenario',
    'Calzado de suela blanda, ropa negra y nada que suene: llaves, pulseras, móvil en silencio y sin pantalla',
    'Idea, sabiendo que vamos tarde: fieltros en las patas de sillas, banco, taburete y bases de las rejas. Si no da tiempo, lo suplimos levantando y apoyando con cuidado',
  ]],
  ['Ensayos de esta semana', '', [
    'Martes 8: cambios a cámara lenta y cronometrados. Marcamos con cinta de carrocero dónde va cada cosa y confirmamos por qué lado sale',
    'Miércoles 9: cambios a velocidad real con su música. Una persona escucha desde el patio de butacas y apunta cada ruido',
    'Jueves 10: pasada completa como en la función, sin parar. Comprobamos que cada cambio cabe en su música y que la seña funciona en los dos lados',
  ]],
  ['Por confirmar el martes', '', [
    'Por qué lado salen el baúl, el galán, el perchero, el cubo de la criada, la mesa y el ventanal (aquí van por el lado que parece más cercano)',
  ]],
];

function reparto20261206b() {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const d = leer();
    const ficha = d.nodos.find(n => n.tipo === 'ficha' && n.datos.reparto);
    if (!ficha) throw new Error('No existe el apartado Reparto.');
    const quitar = new Set([ficha.id]);
    let crece = true;
    while (crece) {
      crece = false;
      d.nodos.forEach(n => { if (n.padre && quitar.has(n.padre) && !quitar.has(n.id)) { quitar.add(n.id); crece = true; } });
    }
    quitar.delete(ficha.id);
    d.nodos = d.nodos.filter(n => !quitar.has(n.id));
    const nuevo = (padre, tipo, pos, datos) => {
      const id = Utilities.getUuid();
      d.nodos.push({ id: id, padre: padre, tipo: tipo, pos: pos, datos: limpio(datos) });
      return id;
    };
    REPARTO_20261206B.forEach(([h, text, lineas], i) => {
      const b = nuevo(ficha.id, 'bloque', i + 1, { h: h, text: text });
      lineas.forEach((t, j) => nuevo(b, 'tarea', j + 1, { t: t }));
    });
    guardar(d);
    Logger.log('Reparto rehecho: ' + quitar.size + ' elementos antiguos fuera, ' + REPARTO_20261206B.length + ' apartados nuevos');
  } finally {
    lock.releaseLock();
  }
}

// 2026-12-07: Luisa actúa en el acto 1 y no está en el cambio del acto 1 al 2 (La tarara).
// Sus tareas de ese cambio pasan a Javier y a Marcos; el cubo de la criada, a Cristina.
const TARARA_20261207 = [
  'Marcos: lebrillo, jarra y taburete al escenario; después, la cesta pequeña con encajes al lateral derecho',
  'Javier: semicírculo con Rocío con 5 de las 6 sillas del centro; la sexta, un poco retirada en la esquina derecha',
  'Rocío: saca las 2 cestas del baúl (sábanas, costurero y abanicos) y las deja delante de las sillas; después, semicírculo con Javier',
  'Elena y Cristina: fuera el baúl, en cuanto Rocío saque las cestas',
  'Elena: fuera la silla gris y las botas',
  'Cristina: fuera el galán con la chaqueta, el perchero con el sombrero, y el cubo y los avíos de la criada',
];

function reparto20261207() {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const d = leer();
    const ficha = d.nodos.find(n => n.tipo === 'ficha' && n.datos.reparto);
    if (!ficha) throw new Error('No existe el apartado Reparto.');
    const bloques = d.nodos.filter(n => n.padre === ficha.id && n.tipo === 'bloque');
    const tarara = bloques.find(b => /^La tarara/.test(b.datos.h || ''));
    const equipos = bloques.find(b => b.datos.h === 'Equipos');
    if (!tarara || !equipos) throw new Error('No encuentro los apartados Equipos o La tarara.');
    tarara.datos.h = 'La tarara · del acto 1 al 2 · 4 min · sin Luisa';
    d.nodos = d.nodos.filter(n => !(n.padre === tarara.id && n.tipo === 'tarea'));
    TARARA_20261207.forEach((t, j) => d.nodos.push({ id: Utilities.getUuid(), padre: tarara.id, tipo: 'tarea', pos: j + 1, datos: { t: t } }));
    const posEq = d.nodos.filter(n => n.padre === equipos.id).reduce((m, n) => Math.max(m, n.pos), 0);
    if (!d.nodos.some(n => n.padre === equipos.id && /^Luisa actúa/.test(n.datos.t || ''))) {
      d.nodos.push({ id: Utilities.getUuid(), padre: equipos.id, tipo: 'tarea', pos: posEq + 1,
        datos: { t: 'Luisa actúa en el acto 1: no está en el cambio del acto 1 al 2 (La tarara)' } });
    }
    guardar(d);
    Logger.log('La tarara sin Luisa: ' + TARARA_20261207.length + ' tareas; aviso añadido en Equipos');
  } finally {
    lock.releaseLock();
  }
}

// ---------- Reorganización 2026-12-07 ----------
// La función como una sola línea: cambios (tipo 'cambio') y actos/normas (tipo 'ficha', datos.k)
// en el nivel superior, ordenados por pos. Cada tarea de un cambio lleva quien ('Marcos,Javier')
// y mov: listo (tener listo antes) | sale | entra | mueve (se mueve en escena) | queda (resumen,
// sin casilla). El lado (derecha/izquierda) se deduce de las personas. Las tareas de un acto
// llevan mov: acto. Se reutilizan los ids de los cambios existentes para no perder sus fotos.
const FUNCION_20261207 = [
  { tipo: 'cambio', reusa: 'previo', datos: { n: 'Antes de empezar', title: 'Montaje previo', time: '5 min' },
    listo: [['Luisa', 'Encajes preparados en el lateral derecho, fuera de escena'],
            ['Rocío', 'Las 2 cestas (sábanas, costurero y abanicos) dentro del baúl']],
    entra: [['Marcos,Javier,Luisa,Elena,Rocío,Cristina', 'Las 3 plataformas'],
            ['Marcos,Javier,Luisa,Elena,Rocío,Cristina', 'Las 6 sillas del centro, desordenadas; bajo la tercera empezando por la izquierda, el canasto pequeño vacío'],
            ['Marcos,Javier', 'Las 4 sillas del fondo de la derecha y la central'],
            ['Elena', 'Las 4 sillas del fondo de la izquierda'],
            ['Elena', 'Silla gris, junto al baúl'],
            ['Rocío,Cristina', 'Baúl, con las telas dentro y las botas delante'],
            ['Cristina', 'Galán de noche con la chaqueta y perchero con el sombrero gris'],
            ['Cristina', 'Cubo y avíos de limpieza de la criada']],
    queda: ['3 plataformas', '9 sillas del fondo: 1 centrada y 4 a cada lado', '6 sillas desordenadas en el centro, con el canasto',
            'Baúl con las botas delante y la silla gris al lado', 'Galán con la chaqueta y perchero con el sombrero', 'Cubo de la criada'] },

  { tipo: 'ficha', datos: { k: 'acto', label: 'Acto 1', title: 'Duelo', time: '28 min',
      escena: 'Abanicos; maltrato a Angustias; «Suave dulzarrona»; Bernarda / Poncia; Martirio / Amelia / Magdalena; entra Adela; María Josefa.' } },

  { tipo: 'cambio', reusa: 'c1', datos: { n: 'Cambio 1', title: 'La tarara', time: '4 min', faltan: 'Luisa (actúa en el acto 1)', sena: 'Marcos / Elena' },
    listo: [['Marcos', 'Lebrillo, jarra y taburete en el lateral derecho'],
            ['Marcos', 'Cesta pequeña con encajes a mano']],
    sale:  [['Elena,Cristina', 'Baúl, en cuanto Rocío saque las cestas'],
            ['Elena', 'Silla gris y botas'],
            ['Cristina', 'Galán con la chaqueta y perchero con el sombrero'],
            ['Cristina', 'Cubo y avíos de la criada']],
    entra: [['Marcos', 'Lebrillo, jarra y taburete'],
            ['Marcos', 'Cesta pequeña con encajes, al lateral derecho']],
    mueve: [['Rocío', 'Saca las 2 cestas del baúl y las deja delante de las sillas'],
            ['Javier,Rocío', '5 de las 6 sillas del centro, en semicírculo'],
            ['Javier', 'La sexta silla, un poco retirada en la esquina derecha']],
    queda: ['Siguen las 3 plataformas y las 9 sillas del fondo', '5 sillas en semicírculo y la sexta en la esquina derecha',
            'Las 2 cestas delante de las sillas', 'Lebrillo, jarra y taburete', 'Cesta de encajes en el lateral derecho'] },

  { tipo: 'ficha', datos: { k: 'acto', label: 'Acto 2', title: 'Cosen', time: '15 min', music: 'Anda jaleo', escena: 'Todas; Poncia / Adela / Martirio.' } },

  { tipo: 'cambio', reusa: 'c2', datos: { n: 'Cambio 2', title: 'Descanso', time: '', faltan: 'Javier (entra en el acto 3)', sena: 'Marcos / Elena',
      nota: 'Sin telón y con el público en la sala: todo con calma y en silencio.' },
    listo: [['Marcos,Luisa', 'Reja y cama derechas, en el lateral derecho'],
            ['Elena,Rocío,Cristina', 'Reja y cama izquierdas, en el lateral izquierdo']],
    sale:  [['Marcos', 'Las 4 sillas del fondo de la derecha y la central'],
            ['Elena', 'Las 4 sillas del fondo de la izquierda'],
            ['Luisa', 'Sillas del semicírculo de la derecha y la de la esquina, menos una (se queda para la reja)'],
            ['Rocío,Cristina', 'Sillas del semicírculo de la izquierda, menos una (se queda para la reja)'],
            ['Rocío,Cristina', 'Las 2 cestas'],
            ['Marcos,Luisa', 'Lebrillo, jarra, taburete y cesta de encajes']],
    entra: [['Marcos,Luisa', 'Reja y cama derechas'],
            ['Elena,Rocío,Cristina', 'Reja y cama izquierdas']],
    mueve: [['Luisa', 'Una silla delante de la reja derecha'],
            ['Rocío', 'Una silla delante de la reja izquierda, enfrentada a la de la derecha'],
            ['Rocío', 'Abanicos a mano en el lateral izquierdo para la escena 20']],
    queda: ['Siguen las 3 plataformas', '2 rejas y 2 camas, una de cada a cada lado', '2 sillas, una delante de cada reja, enfrentadas',
            'Nada más en escena'] },

  { tipo: 'ficha', datos: { k: 'acto', label: 'Acto 3', title: 'Las rejas', time: '4 min', music: 'Herida de amor' } },

  { tipo: 'ficha', datos: { k: 'acto', label: 'Acto 4', title: 'El retrato', time: '14 min',
      escena: 'Martirio / Amelia; entra Bernarda; los velos; maltrato a Martirio; Bernarda / Poncia; cotilleo.' } },

  { tipo: 'cambio', reusa: 'c3', datos: { n: 'Cambio 3', title: 'Nana del caballo grande (El lagarto)', time: '4 min', sena: 'Marcos / Elena' },
    listo: [['Marcos', 'Mesa de la cena montada y servida (están en los postres), lista para entrar rodando'],
            ['Marcos', 'Encender la piedra de la olla justo antes del cambio'],
            ['Rocío', 'Ventanal en el lateral izquierdo'],
            ['Rocío', 'Silla de Bernarda con su alza'],
            ['Luisa', 'Sillas de la derecha de la mesa y la silla gris']],
    sale:  [['Marcos,Javier', 'Reja y cama derechas'],
            ['Elena,Cristina', 'Reja y cama izquierdas; ya fuera, desatornillan el cabecero de una cama para el último acto (con la música, sin herramientas eléctricas)'],
            ['Rocío', 'Abanicos']],
    entra: [['Marcos,Javier', 'La mesa, rodando, ya montada'],
            ['Rocío', 'Ventanal'],
            ['Luisa', 'La silla que preside por la derecha, las 2 de la derecha de la fila y la silla gris (a la derecha, un poco más cerca del público que la mesa)'],
            ['Rocío', 'La silla que preside por la izquierda y las 2 de la izquierda de la fila. La de Bernarda, con alza, en el segundo puesto empezando por la izquierda']],
    queda: ['Mesa servida en el centro y ventanal', '6 sillas en la mesa: 4 en fila y 2 que presiden',
            'Bernarda: la segunda de la fila empezando por la izquierda (vista desde el público), sin contar la que preside. Silla con alza',
            'Silla gris a la derecha, un poco más cerca del público. En total, 7 sillas', 'Cabecero apartado para el último acto'] },

  { tipo: 'ficha', datos: { k: 'acto', label: 'Acto 5', title: 'Cena', time: '11 min', escena: '«Estética Leonardo da Vinci»; Poncia / Criada.' },
    acto: [['Cristina', 'Ayuda a Elena a preparar el caballo']] },

  { tipo: 'cambio', reusa: 'c4', datos: { n: 'Cambio 4', title: 'Romance de la luna luna', time: '4 min', faltan: 'Elena y Javier', sena: 'Marcos / Rocío' },
    listo: [['Rocío,Cristina', 'Banco, sin cabecero, en el lateral izquierdo'],
            ['Cristina', 'Escopeta para Bernarda'],
            ['Rocío', 'Comprobar la paja en el vestido de Adela']],
    sale:  [['Marcos,Luisa', 'La mesa entera, rodando, con todo encima'],
            ['Luisa', 'Sillas de la derecha y la silla gris'],
            ['Rocío', 'Sillas de la izquierda, con la de Bernarda'],
            ['Rocío', 'Ventanal']],
    entra: [['Rocío,Cristina', 'Banco al centro, sin cabecero'],
            ['Cristina', 'Escopeta, preparada para Bernarda']],
    queda: ['Banco en el centro, sin cabecero', 'Escopeta preparada para Bernarda', 'Nada más en escena'] },

  { tipo: 'ficha', datos: { k: 'acto', label: 'Acto 6', title: 'Disparo', time: '15 min', escena: 'María Josefa; Martirio / Adela.' } },

  { tipo: 'ficha', datos: { k: 'acto', label: 'Acto 7', title: 'Coreografía de movimientos', time: '5 min', music: 'Verde que te quiero verde' },
    acto: [['Marcos,Cristina', 'Entra el caballo antes de empezar y sale al terminar, si no lo lleva Elena']] },

  { tipo: 'ficha', datos: { k: 'acto', label: 'Acto 8', title: 'Telón y saludo', music: 'La tarara' } },

  { tipo: 'ficha', datos: { k: 'normas', title: 'Normas y ensayos' },
    bloques: [
      ['La seña de «listos»', [
        'Cada lado termina su lista y comprueba que no queda nada suyo en escena',
        'Marcos en la derecha y Elena en la izquierda (Rocío en el cambio 4) encienden una linterna pequeña con luz azul hacia el suelo, mirando al otro lateral',
        'Con los dos lados encendidos, quien da paso a las actrices les hace la señal (toque en el hombro o pulgar arriba). Nunca de palabra',
        'Si un lado no ha encendido, nadie sale, aunque la música esté acabando',
      ]],
      ['Ruido', [
        'Levantar siempre, nunca arrastrar. Sillas de una en una o de dos en dos, apoyando las cuatro patas a la vez',
        'Mover solo mientras suena la música del cambio. Durante las escenas, entre cajas solo se prepara lo que está lejos del escenario',
        'Calzado de suela blanda, ropa negra y nada que suene: llaves, pulseras, móvil en silencio y sin pantalla',
        'Idea, sabiendo que vamos tarde: fieltros en las patas de sillas, banco, taburete y bases de las rejas. Si no da tiempo, lo suplimos levantando y apoyando con cuidado',
      ]],
      ['Ensayos de esta semana', [
        'Martes 8: cambios a cámara lenta y cronometrados. Marcamos con cinta de carrocero dónde va cada cosa y confirmamos por qué lado sale',
        'Miércoles 9: cambios a velocidad real con su música. Una persona escucha desde el patio de butacas y apunta cada ruido',
        'Jueves 10: pasada completa como en la función, sin parar. Comprobamos que cada cambio cabe en su música y que la seña funciona en los dos lados',
      ]],
      ['Por confirmar el martes', [
        'Por qué lado salen el baúl, el galán, el perchero, el cubo de la criada, la mesa, el ventanal y el banco (aquí van por el lado que parece más cercano)',
        'Si las 2 sillas de las rejas se quedan para la cena o salen en el cambio 3',
      ]],
    ] },
];

// Construye la nueva lista de nodos a partir de los datos actuales (sin tocar nada fuera de la función)
function nuevaFuncion20261207(d, uuid) {
  const cambios = d.nodos.filter(n => n.tipo === 'cambio');
  const busca = {
    previo: cambios.find(n => (n.datos.kind || '') === 'Montaje tramoya'),
    c1: cambios.find(n => (n.datos.title || '') === 'La tarara'),
    c2: cambios.find(n => (n.datos.kind || '') === 'Telón y descanso'),
    c3: cambios.find(n => /^Nana/.test(n.datos.title || '')),
    c4: cambios.find(n => /^Romance/.test(n.datos.title || '')),
  };
  Object.keys(busca).forEach(k => { if (!busca[k]) throw new Error('No encuentro el cambio ' + k); });
  const meta = d.nodos.find(n => n.tipo === 'meta');
  const reusados = Object.keys(busca).map(k => busca[k].id);
  const fotos = d.nodos.filter(n => n.tipo === 'foto' && reusados.indexOf(n.padre) >= 0);
  const nodos = [];
  if (meta) nodos.push({ id: meta.id, padre: null, tipo: 'meta', pos: 0, datos: {
    eyebrow: meta.datos.eyebrow || 'Taller de Teatro · Valverde del Camino',
    lede: 'Guion de tramoya, cambio a cambio. Elige tu nombre y verás primero tu lista de tareas; debajo, el guion completo. Las casillas se guardan solo en tu móvil.' } });
  const add = (id, padre, tipo, pos, datos) => { nodos.push({ id: id || uuid(), padre: padre, tipo: tipo, pos: pos, datos: limpio(datos) }); return nodos[nodos.length - 1].id; };
  FUNCION_20261207.forEach((it, i) => {
    const id = add(it.reusa ? busca[it.reusa].id : null, null, it.tipo, i + 1, it.datos);
    let p = 1;
    ['listo', 'sale', 'entra', 'mueve', 'acto'].forEach(mov => (it[mov] || []).forEach(([q, t]) => add(null, id, 'tarea', p++, { t: t, quien: q, mov: mov })));
    (it.queda || []).forEach(t => add(null, id, 'tarea', p++, { t: t, mov: 'queda' }));
    (it.bloques || []).forEach(([h, lineas], j) => {
      const b = add(null, id, 'bloque', j + 1, { h: h });
      lineas.forEach((t, k) => add(null, b, 'tarea', k + 1, { t: t }));
    });
  });
  fotos.forEach(f => nodos.push(f));
  return nodos;
}

function reorganizar20261207() {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const d = leer();
    if (d.nodos.some(n => n.tipo === 'ficha' && n.datos.k === 'normas')) throw new Error('Ya está reorganizado; no se repite.');
    // Copia de seguridad en la carpeta de la app antes de cambiar nada
    subirArchivo({ name: 'respaldo-antes-de-reorganizar-2026-12-07.json', parents: [props().getProperty('FOLDER_ID')], mimeType: 'application/json' },
      Utilities.newBlob(JSON.stringify(d), 'application/json').getBytes(), 'application/json');
    const antes = d.nodos.length;
    d.nodos = nuevaFuncion20261207(d, () => Utilities.getUuid());
    guardar(d);
    Logger.log('Reorganizado: ' + antes + ' elementos antes, ' + d.nodos.length + ' ahora. Copia de seguridad guardada en la carpeta Tramoya · app.');
  } finally {
    lock.releaseLock();
  }
}

// 2026-12-07: la cama izquierda se convierte en el banco del acto 6 quitándole el cabecero
// nada más salir en el cambio 3. Se deja explícito en el cambio 3 y en el 4.
function camaBanco20261207() {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const d = leer();
    const cambio = n => d.nodos.find(x => x.tipo === 'cambio' && x.datos.n === n);
    const c3 = cambio('Cambio 3'), c4 = cambio('Cambio 4');
    if (!c3 || !c4) throw new Error('No encuentro los cambios 3 y 4');
    const tarea = (c, ini) => {
      const t = d.nodos.find(x => x.padre === c.id && x.tipo === 'tarea' && (x.datos.t || '').indexOf(ini) === 0);
      if (!t) throw new Error('No encuentro la tarea «' + ini + '»; puede que alguien la haya cambiado');
      return t;
    };
    const sale = tarea(c3, 'Reja y cama izquierdas; ya fuera, desatornillan');
    sale.datos.t = 'Reja y cama izquierdas';
    d.nodos.push({ id: Utilities.getUuid(), padre: c3.id, tipo: 'tarea', pos: sale.pos + 0.5, datos: {
      t: 'Nada más salir, desatornillan el cabecero de la cama izquierda: así la cama se convierte en el banco del acto 6 (con la música, sin herramientas eléctricas)',
      quien: 'Elena,Cristina', mov: 'sale' } });
    tarea(c3, 'Cabecero apartado para el último acto').datos.t = 'La cama izquierda, ya sin cabecero, convertida en banco y lista entre bastidores';
    tarea(c4, 'Banco, sin cabecero, en el lateral izquierdo').datos.t = 'El banco (la cama izquierda sin cabecero) en el lateral izquierdo';
    guardar(d);
    Logger.log('Cama convertida en banco: cambio 3 y cambio 4 actualizados');
  } finally {
    lock.releaseLock();
  }
}

// 2026-12-08: el banco sale de la cama DERECHA, no de la izquierda. Pasa al lado derecho:
// en el cambio 3 la desatornillan Marcos y Javier; en el cambio 4 la tienen lista y la meten Marcos y Luisa.
function camaDerecha20261208() {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const d = leer();
    const cambio = n => d.nodos.find(x => x.tipo === 'cambio' && x.datos.n === n);
    const c3 = cambio('Cambio 3'), c4 = cambio('Cambio 4');
    if (!c3 || !c4) throw new Error('No encuentro los cambios 3 y 4');
    const tarea = (c, ini) => {
      const t = d.nodos.find(x => x.padre === c.id && x.tipo === 'tarea' && (x.datos.t || '').indexOf(ini) === 0);
      if (!t) throw new Error('No encuentro la tarea «' + ini + '»; puede que alguien la haya cambiado');
      return t;
    };
    const derecha = tarea(c3, 'Reja y cama derechas');
    const desatornillar = tarea(c3, 'Nada más salir, desatornillan el cabecero de la cama izquierda');
    desatornillar.datos.t = 'Nada más salir, desatornillan el cabecero de la cama derecha: así la cama se convierte en el banco del acto 6 (con la música, sin herramientas eléctricas)';
    desatornillar.datos.quien = 'Marcos,Javier';
    desatornillar.pos = derecha.pos + 0.5;
    tarea(c3, 'La cama izquierda, ya sin cabecero').datos.t = 'La cama derecha, ya sin cabecero, convertida en banco y lista entre bastidores';
    const listo = tarea(c4, 'El banco (la cama izquierda sin cabecero)');
    listo.datos.t = 'El banco (la cama derecha sin cabecero) en el lateral derecho';
    listo.datos.quien = 'Marcos,Luisa';
    tarea(c4, 'Banco al centro, sin cabecero').datos.quien = 'Marcos,Luisa';
    guardar(d);
    Logger.log('Banco pasado a la cama derecha: cambio 3 y cambio 4 actualizados');
  } finally {
    lock.releaseLock();
  }
}

// 2026-12-08: reparto más equilibrado entre Marcos, Elena, Rocío y Cristina, y el cabecero
// de la cama derecha se desatornilla con calma durante el acto 5 en vez de en el cambio 3.
function reequilibrar20261208() {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const d = leer();
    const momento = n => {
      const m = d.nodos.find(x => (x.tipo === 'cambio' && x.datos.n === n) || (x.tipo === 'ficha' && x.datos.label === n));
      if (!m) throw new Error('No encuentro ' + n);
      return m;
    };
    const tarea = (m, ini, quien) => {
      const t = d.nodos.find(x => x.padre === m.id && x.tipo === 'tarea' && (x.datos.t || '').indexOf(ini) === 0 && x.datos.quien === quien);
      if (!t) throw new Error('No encuentro «' + ini + '» de ' + quien + '; puede que alguien la haya cambiado');
      return t;
    };
    const pasar = (m, ini, de, a) => { tarea(m, ini, de).datos.quien = a; };
    const previo = momento('Antes de empezar'), c1 = momento('Cambio 1'), c2 = momento('Cambio 2'), c3 = momento('Cambio 3'), a5 = momento('Acto 5');
    // Lado izquierdo: de Rocío a Elena
    pasar(previo, 'Las 2 cestas (sábanas, costurero y abanicos) dentro del baúl', 'Rocío', 'Elena');
    pasar(c2, 'Abanicos a mano en el lateral izquierdo', 'Rocío', 'Elena');
    pasar(c3, 'Ventanal en el lateral izquierdo', 'Rocío', 'Elena');
    const ventanal = d.nodos.find(x => x.padre === c3.id && x.tipo === 'tarea' && x.datos.t === 'Ventanal' && x.datos.mov === 'entra' && x.datos.quien === 'Rocío');
    if (!ventanal) throw new Error('No encuentro «Ventanal» (entra) de Rocío en el cambio 3');
    ventanal.datos.quien = 'Elena';
    pasar(c3, 'Silla de Bernarda con su alza', 'Rocío', 'Elena');
    // Lado derecho
    pasar(c1, 'Cesta pequeña con encajes a mano', 'Marcos', 'Javier');
    pasar(c1, 'Cesta pequeña con encajes, al lateral derecho', 'Marcos', 'Javier');
    pasar(c3, 'Encender la piedra de la olla', 'Marcos', 'Luisa');
    const desatornillar = tarea(c3, 'Nada más salir, desatornillan el cabecero de la cama derecha', 'Marcos,Javier');
    d.nodos = d.nodos.filter(x => x !== desatornillar);
    const queda = d.nodos.find(x => x.padre === c3.id && x.tipo === 'tarea' && (x.datos.t || '').indexOf('La cama derecha, ya sin cabecero') === 0);
    if (queda) queda.datos.t = 'La cama derecha, entera, apartada entre bastidores (en el acto 5 se le quita el cabecero)';
    const posA5 = d.nodos.filter(x => x.padre === a5.id).reduce((m, x) => Math.max(m, x.pos), 0);
    d.nodos.push({ id: Utilities.getUuid(), padre: a5.id, tipo: 'tarea', pos: posA5 + 1, datos: {
      t: 'Desatornilla con calma el cabecero de la cama derecha para convertirla en el banco del acto 6 (entre bastidores, lejos del escenario y sin ruido)',
      quien: 'Marcos', mov: 'acto' } });
    guardar(d);
    const n = {};
    d.nodos.filter(x => x.tipo === 'tarea' && x.datos.quien && x.datos.mov !== 'queda').forEach(x => x.datos.quien.split(',').forEach(p => n[p] = (n[p] || 0) + 1));
    Logger.log('Reparto reequilibrado: ' + JSON.stringify(n));
  } finally {
    lock.releaseLock();
  }
}

// 9-dic-2026: cambios de Marcos (8 sillas, cestas por la derecha, lebrillo por la izquierda,
// Rocío al lado derecho en el descanso, rejas y camas en la Nana, escopeta, paja, caballo)
function cambios20261209() {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const d = leer();
    const nodo = (id, ini) => {
      const n = d.nodos.find(x => x.id === id);
      if (!n) throw new Error('No encuentro ' + id + ' («' + ini + '»)');
      const t = n.tipo === 'tarea' ? (n.datos.t || '') : (n.datos.n || n.datos.label || '');
      if (t.indexOf(ini) !== 0) throw new Error('«' + ini + '» ha cambiado: ahora pone «' + t + '»');
      return n;
    };
    const ed = (id, ini, cambios) => Object.assign(nodo(id, ini).datos, cambios);
    const quita = (id, ini) => { const n = nodo(id, ini); d.nodos = d.nodos.filter(x => x !== n); };
    const tras = (id, ini, datos) => {
      const ref = nodo(id, ini);
      const her = d.nodos.filter(x => x.padre === ref.padre).sort((a, b) => a.pos - b.pos);
      const nuevo = { id: Utilities.getUuid(), padre: ref.padre, tipo: 'tarea', pos: 0, datos: datos };
      her.splice(her.indexOf(ref) + 1, 0, nuevo);
      her.forEach((x, i) => x.pos = i + 1);
      d.nodos.push(nuevo);
      return nuevo;
    };
    const alFinal = (padreId, ini, datos) => {
      const p = nodo(padreId, ini);
      const pos = d.nodos.filter(x => x.padre === p.id).reduce((m, x) => Math.max(m, x.pos), 0);
      d.nodos.push({ id: Utilities.getUuid(), padre: p.id, tipo: 'tarea', pos: pos + 1, datos: datos });
    };

    // ---- Montaje previo ----
    ed('72310629-1266-4e06-a598-7d62ee3254ea', 'Encajes preparados', { t: 'Cesta pequeña con encajes preparada en el lateral izquierdo, fuera de escena', quien: 'Elena' });
    ed('033e3921-414b-43a1-a10d-02fd5230e112', 'Las 2 cestas', { t: 'Las 2 cestas (sábanas, costurero y abanicos) preparadas en el lateral derecho, fuera de escena. Ya no van en el baúl', quien: 'Luisa' });
    ed('ea8601be-5f1f-41ed-88ce-a214503fae9b', 'Las 4 sillas del fondo de la derecha', { t: 'Las 4 sillas del fondo de la derecha' });
    ed('63f5dc79-40d2-4937-b85c-bf9e38f30b36', 'Galán de noche', { t: 'Galán de noche con la chaqueta y perchero con el sombrero gris y la bufanda' });
    quita('c48bc627-d0d0-46c1-a25a-0615b373aed5', 'Cubo y avíos');
    ed('bf3e300e-48b7-41bb-9f6e-6d08fb6c7481', '9 sillas del fondo', { t: '8 sillas del fondo: 4 a cada lado' });
    ed('10677f72-873a-4f65-8bc5-02b378e04432', 'Galán con la chaqueta', { t: 'Galán con la chaqueta y perchero con el sombrero y la bufanda' });
    ed('852f12c3-88bb-43b3-8efa-3ca2d8b18487', 'Cubo de la criada', { t: 'Cubo de la criada (lo pone ella, no la tramoya)' });

    // ---- Cambio 1 · La tarara ----
    ed('0d665d08-151b-4f5a-858e-6944c6339e14', 'Lebrillo, jarra y taburete', { t: 'Lebrillo, jarra, taburete y toalla en el lateral izquierdo', quien: 'Rocío' });
    ed('2aa16b34-f9d4-4cd0-b04d-3994e8c4a5d4', 'Cesta pequeña con encajes', { t: 'Cesta pequeña con encajes a mano en el lateral izquierdo, para que la metan las actrices', quien: 'Elena' });
    ed('94d15f77-87f0-42cf-9733-d83753fbb6c1', 'Baúl', { t: 'Baúl' });
    ed('284856fc-4d4d-494c-b4e3-9e681455c7fa', 'Galán con la chaqueta', { t: 'Galán con la chaqueta y perchero con el sombrero y la bufanda' });
    quita('bc8ad9e3-67e4-4224-8e01-dec9628e133b', 'Cubo y avíos');
    ed('a1f5d483-4b5d-4fb0-a9d0-76e35a16f3ad', 'Lebrillo, jarra y taburete', { t: 'Lebrillo, jarra, taburete y toalla, desde el lateral izquierdo', quien: 'Rocío' });
    quita('7f53f3c1-263f-418a-9460-e351e35a1c63', 'Cesta pequeña con encajes');
    ed('00fe43bd-4cbe-4078-90b0-1247ee9df21e', 'Saca las 2 cestas', { t: 'Las 2 cestas, desde el lateral derecho; se dejan delante de las sillas', quien: 'Marcos', mov: 'entra' });
    ed('dbae5191-0617-403c-8590-32228643fe55', 'Siguen las 3 plataformas', { t: 'Siguen las 3 plataformas y las 8 sillas del fondo' });
    ed('6527caca-bb9d-422d-be9c-dd6559f8cadd', 'Lebrillo, jarra y taburete', { t: 'Lebrillo, jarra, taburete y toalla' });
    ed('c2d6f462-77f7-4eab-ba9f-8d3edfd91548', 'Cesta de encajes', { t: 'Cesta de encajes, que meten las actrices por el lateral izquierdo' });

    // ---- Acto 2: aviso a Rocío ----
    alFinal('d0b4eb15-d4fa-42c7-8fbb-e6c5c23f53e7', 'Acto 2', { t: 'Antes de que acabe el acto, pásate al lateral derecho: en el descanso trabajas con Marcos', quien: 'Rocío', mov: 'acto' });

    // ---- Cambio 2 · Descanso ----
    const c2 = nodo('9fe616d3-7ea0-4c42-bf60-47482d9f4570', 'Cambio 2');
    c2.datos.cruza = 'Rocío:der';
    c2.datos.nota = 'Sin telón y con el público en la sala: todo con calma y en silencio. En este cambio Rocío trabaja en el lateral derecho.';
    ed('67756554-72db-4497-9145-34d5f4b3153d', 'Reja y cama derechas', { quien: 'Marcos,Rocío' });
    tras('67756554-72db-4497-9145-34d5f4b3153d', 'Reja y cama derechas', { t: 'Comprobar que Rocío ya está en el lateral derecho', quien: 'Marcos', mov: 'listo' });
    ed('0744f140-27f0-46b1-85a5-0bd5f44f4b9f', 'Reja y cama izquierdas', { quien: 'Elena,Cristina' });
    ed('1d18d820-b01c-4a2f-8017-1317e9c3dee4', 'Las 4 sillas del fondo de la derecha', { t: 'Las 4 sillas del fondo de la derecha' });
    ed('46fc10b0-2013-4b2b-a8ef-c32d943578a5', 'Sillas del semicírculo', { t: 'Todas las sillas del semicírculo y la de la esquina, menos las 2 que se quedan para las rejas', quien: 'Luisa' });
    quita('bc4b9217-25e1-48a7-b538-05eb60781de6', 'Sillas del semicírculo de la izquierda');
    ed('725a970d-2b41-445d-901a-1071312d2bbe', 'Las 2 cestas', { t: 'Las 2 cestas, por el lateral derecho', quien: 'Rocío' });
    ed('e2f2ebe1-a21e-4f13-b05c-8575d3ff1bd0', 'Lebrillo, jarra, taburete', { t: 'Lebrillo, jarra, taburete y toalla, por el lateral izquierdo (cruzando por detrás)', quien: 'Luisa' });
    tras('e2f2ebe1-a21e-4f13-b05c-8575d3ff1bd0', 'Lebrillo, jarra, taburete', { t: 'Cesta de encajes, por el lateral izquierdo', quien: 'Cristina', mov: 'sale' });
    ed('0297a1ec-1549-462f-9503-a6ff7cdfeb4a', 'Reja y cama derechas', { t: 'Reja derecha: la suben entre los dos', quien: 'Marcos,Rocío' });
    tras('0297a1ec-1549-462f-9503-a6ff7cdfeb4a', 'Reja derecha', { t: 'Cama derecha', quien: 'Marcos', mov: 'entra' });
    ed('2127e8ba-65c7-4831-a747-80d86583f11f', 'Reja y cama izquierdas', { quien: 'Elena,Cristina' });
    ed('186ce327-c7cc-4967-b751-e9085ceac10e', 'Una silla delante de la reja derecha', { quien: 'Marcos,Rocío' });
    ed('24b813cf-1dc1-4176-a4f3-242895ad8fbb', 'Una silla delante de la reja izquierda', { quien: 'Elena,Cristina' });
    quita('332cd0f2-e307-4465-829f-f480a5731354', 'Abanicos a mano');

    // ---- Acto 3: Rocío vuelve ----
    alFinal('7561cb01-cecf-405a-a021-e67c6542ecc2', 'Acto 3', { t: 'Vuelve a tu lateral, el izquierdo', quien: 'Rocío', mov: 'acto' });

    // ---- Cambio 3 · Nana del caballo grande ----
    ed('10b32b52-48ca-43f4-8785-c20ef0c452ad', 'Silla de Bernarda', { quien: 'Cristina' });
    ed('a872f47f-3185-4d11-98a0-cf0db25d60db', 'Reja y cama derechas', { t: 'Reja derecha: la bajan entre los dos', quien: 'Marcos,Javier' });
    const camaD = tras('a872f47f-3185-4d11-98a0-cf0db25d60db', 'Reja derecha', { t: 'Cama derecha', quien: 'Marcos', mov: 'sale' });
    tras(camaD.id, 'Cama derecha', { t: 'Silla de delante de la reja derecha', quien: 'Javier', mov: 'sale' });
    ed('3642aa84-d340-4884-ba3f-ef682ae0b783', 'Reja y cama izquierdas', { t: 'Reja izquierda: la bajan entre las dos', quien: 'Elena,Cristina' });
    const camaI = tras('3642aa84-d340-4884-ba3f-ef682ae0b783', 'Reja izquierda', { t: 'Cama izquierda (una de las dos)', quien: 'Elena,Cristina', mov: 'sale' });
    tras(camaI.id, 'Cama izquierda', { t: 'Silla de delante de la reja izquierda', quien: 'Rocío', mov: 'sale' });
    quita('d70e1193-593d-4615-be8e-bab2b46127a2', 'Abanicos');
    ed('2e7be7b5-d6c7-4f35-b870-cfb0ce1bc7dd', 'La silla que preside por la izquierda', { t: 'La silla que preside por la izquierda y la primera de la fila empezando por la izquierda', quien: 'Rocío' });
    tras('2e7be7b5-d6c7-4f35-b870-cfb0ce1bc7dd', 'La silla que preside por la izquierda', { t: 'La silla de Bernarda, con alza, en el segundo puesto de la fila empezando por la izquierda', quien: 'Cristina', mov: 'entra' });

    // ---- Acto 5 ----
    ed('bd83f11e-af82-4fb6-ab5d-417525ba28f9', 'Desatornilla con calma', { t: 'Desencaja con calma el cabecero de la cama derecha para convertirla en el banco del acto 6 (entre bastidores, lejos del escenario y sin ruido)' });

    // ---- Cambio 4 · Romance de la luna luna ----
    ed('c4c8ab62-d8ec-4977-a83e-88c3182ea906', 'Comprobar la paja', { t: 'Ponerle la paja en el vestido a Adela', quien: 'Marcos' });
    ed('bc1f35e0-8a2c-4270-8415-58fa5e13b785', 'Escopeta para Bernarda', { t: 'Escopeta a mano, pendiente de dársela ágilmente a Bernarda', quien: 'Rocío' });
    quita('9fb407e1-5314-41d0-8d5a-28640e24b221', 'Escopeta');
    quita('fba5dc23-78ad-4e12-9a7d-d691500e1c11', 'Escopeta preparada');
    ed('dcd6d030-ab9b-4c0d-bd91-0d32e643677d', 'La mesa entera', { t: 'La mesa entera, rodando, con todo encima (Luisa sola)', quien: 'Luisa' });

    // ---- Acto 7 ----
    ed('fe5c8aad-0897-4251-b482-23b9801a4884', 'Entra el caballo', { t: 'Ayudan a Elena a colocarse el caballo', quien: 'Cristina,Rocío' });

    // ---- Por confirmar ----
    ed('fdeadb22-38bd-4a8a-aae2-182246c3f8e6', 'Por qué lado salen', { t: 'Por qué lado salen el baúl, el galán, el perchero, la mesa, el ventanal y el banco (aquí van por el lado que parece más cercano)' });
    quita('2c562c20-267d-4535-a388-a86647005871', 'Si las 2 sillas de las rejas');

    guardar(d);
    const n = {};
    d.nodos.filter(x => x.tipo === 'tarea' && x.datos.quien && x.datos.mov !== 'queda').forEach(x => x.datos.quien.split(',').forEach(p => n[p] = (n[p] || 0) + 1));
    Logger.log('Cambios del 9-dic aplicados: ' + JSON.stringify(n));
  } finally {
    lock.releaseLock();
  }
}
