// index.js — volledig bestand (auto-login + betere foutmeldingen)

/* ========= API-basis & token-helper ========= */
function resolveApiBase() {
  const fromWindow = window.KOOKKEUZE_API_BASE;
  const fromMeta = document
    .querySelector('meta[name="kookkeuze-api-base"]')
    ?.getAttribute('content');

  const base = (fromWindow || fromMeta || window.location.origin || '').trim();
  return base.replace(/\/+$/, '');
}

const API_BASE = resolveApiBase();
const RECIPE_NOTE_STORAGE_KEY = 'kookkeuze_recipe_notes_v1';
const DEFAULT_DATABASE_STORAGE_KEY = 'kookkeuze_default_database_owner_ids_v1';
let recipeNotesCache = {};
let recipeNotesLoadedContext = null;
let recipeNotesLoadPromise = null;
let recipeNotesLoadingContext = null;

const authHeaders = () => {
  const t = getValidToken();
  return t ? { Authorization: `Bearer ${t}` } : {};
};

function decodeJwtPayload(token) {
  try {
    const payloadPart = token.split('.')[1];
    if (!payloadPart) return null;
    const normalized = payloadPart.replace(/-/g, '+').replace(/_/g, '/');
    const base64 = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    return JSON.parse(atob(base64));
  } catch (_err) {
    return null;
  }
}

// Of er tijdens dit bezoek een verlopen sessie is opgeruimd. Zo weten we het
// verschil tussen 'log opnieuw in' en een bezoeker die nog geen account heeft.
let sessionExpiredThisVisit = false;

function getValidToken() {
  const token = localStorage.getItem('token');
  if (!token) return null;

  const payload = decodeJwtPayload(token);
  if (!payload || !payload.exp) {
    localStorage.removeItem('token');
    return null;
  }

  if (Date.now() >= payload.exp * 1000) {
    localStorage.removeItem('token');
    sessionExpiredThisVisit = true;
    return null;
  }

  return token;
}

function getCurrentUserPayload() {
  const token = getValidToken();
  if (!token) return null;
  return decodeJwtPayload(token);
}

function getCurrentUserId() {
  return Number(getCurrentUserPayload()?.id || 0) || null;
}

function toPositiveInt(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function getDefaultDatabaseStore() {
  try {
    const raw = localStorage.getItem(DEFAULT_DATABASE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_err) {
    return {};
  }
}

function saveDefaultDatabaseStore(store) {
  try {
    localStorage.setItem(DEFAULT_DATABASE_STORAGE_KEY, JSON.stringify(store));
  } catch (_err) {
    // negeer opslagfouten stilletjes
  }
}

function getPreferredDatabaseOwnerId(userId = getCurrentUserId()) {
  const safeUserId = toPositiveInt(userId);
  if (!safeUserId) return null;
  const store = getDefaultDatabaseStore();
  return toPositiveInt(store[String(safeUserId)]);
}

function setPreferredDatabaseOwnerId(ownerUserId, userId = getCurrentUserId()) {
  const safeUserId = toPositiveInt(userId);
  if (!safeUserId) return;
  const store = getDefaultDatabaseStore();
  const safeOwnerId = toPositiveInt(ownerUserId);
  if (safeOwnerId) {
    store[String(safeUserId)] = safeOwnerId;
  } else {
    delete store[String(safeUserId)];
  }
  saveDefaultDatabaseStore(store);
}

function getFallbackDatabaseOwnerId(databases = accessibleDatabases) {
  const fallbackDb = databases.find(db => !!db.is_personal) || databases[0];
  return fallbackDb ? toPositiveInt(fallbackDb.owner_user_id) : null;
}

function getActiveDatabaseMeta() {
  const activeId = Number(localStorage.getItem('activeDatabaseOwnerId') || 0);
  if (!activeId) return null;
  return accessibleDatabases.find(db => Number(db.owner_user_id) === activeId) || null;
}

function getActiveDatabaseOwnerId() {
  const stored = Number(localStorage.getItem('activeDatabaseOwnerId') || 0);
  if (Number.isInteger(stored) && stored > 0) return stored;
  const personal = accessibleDatabases.find(db => !!db.is_personal);
  return personal ? Number(personal.owner_user_id) : null;
}

function isSharedDatabaseActive() {
  const activeDb = getActiveDatabaseMeta();
  return !!activeDb && !activeDb.is_personal;
}

function getSharedDatabaseTargets() {
  const activeId = getActiveDatabaseOwnerId();
  return accessibleDatabases.filter(db =>
    !db.is_personal && Number(db.owner_user_id) !== Number(activeId)
  );
}

function appendActiveDatabaseParam(params) {
  const ownerId = getActiveDatabaseOwnerId();
  if (ownerId) params.set('dbOwnerId', String(ownerId));
}

function withActiveDatabaseBody(payload = {}) {
  const ownerId = getActiveDatabaseOwnerId();
  return ownerId ? { ...payload, dbOwnerId: ownerId } : payload;
}

function ensureLoggedInOrNotify(targetEl) {
  if (getValidToken()) return true;

  if (targetEl) {
    targetEl.innerHTML = sessionExpiredThisVisit
      ? '<p>Je sessie is verlopen. <button type="button" class="inline-link-btn" data-guest-login>Log opnieuw in</button> om verder te gaan.</p>'
      : guestAccountPromptHtml();
  }
  if (typeof updateAuthUI === 'function') updateAuthUI();
  return false;
}

// True wanneer er geen ingelogde gebruiker is (bezoeker ziet dan demo-data).
function isGuestUser() {
  return !getValidToken();
}

// Voor een bezoeker zonder account: geen 'sessie verlopen', maar uitleggen
// waarom een account nodig is, met de weg ernaartoe erbij.
function guestAccountPromptHtml() {
  return `
    <div class="guest-account-prompt" role="note">
      <p class="guest-account-prompt-title">Maak een gratis account aan</p>
      <p class="guest-account-prompt-text">Dan bewaren we je recepten en weekmenu's in je eigen kookboek.</p>
      <div class="guest-account-prompt-actions">
        <button type="button" class="green-btn" data-guest-register>Gratis account</button>
        <button type="button" class="ghost-btn" data-guest-login>Ik heb al een account</button>
      </div>
    </div>`;
}

// Subtiele banner boven demo-data voor niet-ingelogde bezoekers, met CTA naar
// registratie.
function guestDemoBannerHtml() {
  return `
    <div class="guest-demo-banner" role="note">
      <span class="guest-demo-banner-text">Dit zijn voorbeeldrecepten. Met een gratis account maak je je eigen kookboek.</span>
      <button type="button" class="guest-demo-banner-cta" data-guest-register>Gratis account</button>
    </div>`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/`/g, '&#96;');
}

// Href voor een recept-link, al ge-escaped. Alleen http(s) en onze eigen
// receptpagina's; al het andere (javascript:, data:) wordt een dode link.
function safeRecipeHref(url) {
  const value = String(url || '').trim();
  if (/^https?:\/\//i.test(value) || /^\/recept\/\d+$/.test(value)) return escapeAttr(value);
  return '#';
}

function normalizeRecipeNoteUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function getRecipeNoteIdentity(recipeId, recipeUrl) {
  const safeId = Number(recipeId);
  if (Number.isInteger(safeId) && safeId > 0) {
    return `id:${safeId}`;
  }
  const safeUrl = normalizeRecipeNoteUrl(recipeUrl);
  return safeUrl ? `url:${safeUrl}` : '';
}

function getRecipeNoteContextKey() {
  const userId = getCurrentUserId() || 'guest';
  const databaseId = getActiveDatabaseOwnerId() || 'default';
  return `u:${userId}|db:${databaseId}`;
}

function getLegacyRecipeNotesStore() {
  try {
    const raw = localStorage.getItem(RECIPE_NOTE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_err) {
    return {};
  }
}

function saveLegacyRecipeNotesStore(store) {
  try {
    localStorage.setItem(RECIPE_NOTE_STORAGE_KEY, JSON.stringify(store));
  } catch (_err) {
    // negeer opslagfouten stilletjes
  }
}

function getLegacyRecipeNoteKey(recipeId, recipeUrl) {
  const identity = getRecipeNoteIdentity(recipeId, recipeUrl);
  return identity ? `${getRecipeNoteContextKey()}|${identity}` : '';
}

function getLegacyRecipeNote(recipeId, recipeUrl) {
  const store = getLegacyRecipeNotesStore();
  const key = getLegacyRecipeNoteKey(recipeId, recipeUrl);
  if (!key) return '';
  return String(store[key] || '').trim();
}

function setLegacyRecipeNote(recipeId, recipeUrl, text) {
  const store = getLegacyRecipeNotesStore();
  const key = getLegacyRecipeNoteKey(recipeId, recipeUrl);
  if (!key) return;
  const cleaned = String(text || '').trim();
  if (cleaned) {
    store[key] = cleaned;
  } else {
    delete store[key];
  }
  saveLegacyRecipeNotesStore(store);
}

function removeLegacyRecipeNotes(keys) {
  if (!Array.isArray(keys) || keys.length === 0) return;
  const store = getLegacyRecipeNotesStore();
  let changed = false;
  keys.forEach(key => {
    if (key && Object.prototype.hasOwnProperty.call(store, key)) {
      delete store[key];
      changed = true;
    }
  });
  if (changed) saveLegacyRecipeNotesStore(store);
}

function clearRecipeNotesCache() {
  recipeNotesCache = {};
  recipeNotesLoadedContext = null;
  recipeNotesLoadPromise = null;
  recipeNotesLoadingContext = null;
}

function setRecipeNoteCacheEntry(recipeId, recipeUrl, text) {
  const identity = getRecipeNoteIdentity(recipeId, recipeUrl);
  if (!identity) return;
  const cleaned = String(text || '').trim();
  if (cleaned) {
    recipeNotesCache[identity] = cleaned;
  } else {
    delete recipeNotesCache[identity];
  }
}

function getLegacyRecipeNotesForCurrentContext() {
  const prefix = `${getRecipeNoteContextKey()}|`;
  return Object.entries(getLegacyRecipeNotesStore())
    .filter(([key, value]) => key.startsWith(prefix) && String(value || '').trim())
    .map(([storageKey, value]) => {
      const identity = storageKey.slice(prefix.length);
      const recipeId = identity.startsWith('id:') ? Number(identity.slice(3)) : '';
      const recipeUrl = identity.startsWith('url:') ? identity.slice(4) : '';
      return {
        storageKey,
        identity,
        recipeId: Number.isInteger(recipeId) && recipeId > 0 ? recipeId : '',
        recipeUrl,
        noteText: String(value || '').trim()
      };
    });
}

async function persistRecipeNoteToServer(recipeId, recipeUrl, text) {
  const body = withActiveDatabaseBody({
    recipe_id: Number(recipeId) > 0 ? Number(recipeId) : null,
    recipe_url: normalizeRecipeNoteUrl(recipeUrl),
    note_text: String(text || '').trim()
  });
  const res = await fetch(`${API_BASE}/api/recipe-notes`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || 'Kon notitie niet opslaan.');
  }
  return data;
}

async function deleteRecipeNoteFromServer(recipeId, recipeUrl) {
  const body = withActiveDatabaseBody({
    recipe_id: Number(recipeId) > 0 ? Number(recipeId) : null,
    recipe_url: normalizeRecipeNoteUrl(recipeUrl)
  });
  const res = await fetch(`${API_BASE}/api/recipe-notes`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || 'Kon notitie niet verwijderen.');
  }
  return data;
}

async function migrateLegacyRecipeNotesForCurrentContext() {
  if (!getValidToken() || !getActiveDatabaseOwnerId()) return;
  const pendingEntries = getLegacyRecipeNotesForCurrentContext()
    .filter(entry => entry.noteText && !recipeNotesCache[entry.identity]);
  if (pendingEntries.length === 0) return;

  const migratedKeys = [];
  for (const entry of pendingEntries) {
    try {
      await persistRecipeNoteToServer(entry.recipeId, entry.recipeUrl, entry.noteText);
      setRecipeNoteCacheEntry(entry.recipeId, entry.recipeUrl, entry.noteText);
      migratedKeys.push(entry.storageKey);
    } catch (err) {
      console.error('Kon lokale receptnotitie niet migreren:', err);
    }
  }

  if (migratedKeys.length) removeLegacyRecipeNotes(migratedKeys);
}

async function ensureRecipeNotesLoaded(force = false) {
  const hasServerContext = !!(getValidToken() && getActiveDatabaseOwnerId());
  const contextKey = getRecipeNoteContextKey();

  if (!hasServerContext) {
    if (!getValidToken()) clearRecipeNotesCache();
    refreshRecipeNoteButtons();
    return recipeNotesCache;
  }

  if (!force && recipeNotesLoadedContext === contextKey) {
    return recipeNotesCache;
  }

  if (!force && recipeNotesLoadPromise && recipeNotesLoadingContext === contextKey) {
    return recipeNotesLoadPromise;
  }

  recipeNotesLoadingContext = contextKey;
  recipeNotesLoadPromise = (async () => {
    const params = new URLSearchParams();
    appendActiveDatabaseParam(params);
    const res = await fetch(`${API_BASE}/api/recipe-notes?${params.toString()}`, {
      headers: authHeaders()
    });
    const rows = await res.json().catch(() => []);
    if (!res.ok) {
      throw new Error(rows.error || 'Kon receptnotities niet laden.');
    }

    const nextCache = {};
    (Array.isArray(rows) ? rows : []).forEach(row => {
      const identity = row.recipe_key || getRecipeNoteIdentity(row.recipe_id, row.recipe_url || '');
      const noteText = String(row.note_text || '').trim();
      if (identity && noteText) {
        nextCache[identity] = noteText;
      }
    });
    recipeNotesCache = nextCache;
    recipeNotesLoadedContext = contextKey;

    await migrateLegacyRecipeNotesForCurrentContext();
    refreshRecipeNoteButtons();
    return recipeNotesCache;
  })().catch(err => {
    console.error(err);
    return recipeNotesCache;
  }).finally(() => {
    if (recipeNotesLoadingContext === contextKey) {
      recipeNotesLoadPromise = null;
      recipeNotesLoadingContext = null;
    }
  });

  return recipeNotesLoadPromise;
}

function getRecipeNote(recipeId, recipeUrl) {
  const identity = getRecipeNoteIdentity(recipeId, recipeUrl);
  if (!identity) return '';
  if (recipeNotesLoadedContext === getRecipeNoteContextKey()) {
    return String(recipeNotesCache[identity] || '').trim();
  }
  return getLegacyRecipeNote(recipeId, recipeUrl);
}

async function saveRecipeNote(recipeId, recipeUrl, text) {
  const cleaned = String(text || '').trim();
  if (getValidToken() && getActiveDatabaseOwnerId()) {
    if (cleaned) {
      await persistRecipeNoteToServer(recipeId, recipeUrl, cleaned);
    } else {
      await deleteRecipeNoteFromServer(recipeId, recipeUrl);
    }
    setRecipeNoteCacheEntry(recipeId, recipeUrl, cleaned);
  }
  setLegacyRecipeNote(recipeId, recipeUrl, cleaned);
}

function renderRecipeNoteButton(recipeId, recipeUrl, recipeTitle, extraClass = '') {
  const hasNote = !!getRecipeNote(recipeId, recipeUrl);
  const safeId = Number(recipeId) > 0 ? String(Number(recipeId)) : '';
  const safeUrl = escapeAttr(encodeURIComponent(recipeUrl || ''));
  const safeTitle = escapeAttr(recipeTitle || 'Recept');
  const label = hasNote ? `Bewerk notitie voor ${safeTitle}` : `Voeg notitie toe aan ${safeTitle}`;
  return `
    <button
      type="button"
      class="recipe-note-trigger${hasNote ? ' has-note' : ''}${extraClass ? ` ${extraClass}` : ''}"
      data-recipe-note-btn
      data-recipe-id="${safeId}"
      data-recipe-url="${safeUrl}"
      data-recipe-title="${safeTitle}"
      aria-label="${label}"
      title="${label}"
    >
      <img src="icons/notitie.svg" alt="" class="recipe-trigger-icon-img" />
      <span>Notitie</span>
    </button>
  `;
}

/* ========= RECEPT AFBEELDINGEN ========= */
const recipeImageCache = new Map();
// Verzoeken die nog onderweg zijn. De cache hierboven wordt pas gevuld als het
// antwoord binnen is, dus twee aanvragen voor hetzelfde recept die kort na
// elkaar vertrekken missen elkaar en gaan allebei het net op. Op de
// overzichtspagina gebeurde dat bij elk plaatje: achttien verzoeken voor negen
// afbeeldingen.
const recipeImageInFlight = new Map();
let pendingResetToken = null;

// Eigen recepten wijzen naar een pagina op Kookkeuze zelf ("/recept/12") in
// plaats van naar een externe site.
function isOwnRecipeUrl(url) {
  return /^\/recept\/\d+$/.test(String(url || '').trim());
}

function getOwnRecipeId(url) {
  const match = /^\/recept\/(\d+)$/.exec(String(url || '').trim());
  return match ? match[1] : '';
}

// De foto van een eigen recept zit achter dezelfde toegangscontrole als het
// recept, dus een gewone <img src> zonder token werkt niet. Ophalen als blob.
function fetchOwnRecipePhoto(url) {
  const id = getOwnRecipeId(url);
  if (!id) return Promise.resolve(null);

  return fetch(`${API_BASE}/api/recipes/own/${id}/photo`, { headers: authHeaders() })
    .then(res => (res.ok ? res.blob() : null))
    .then(blob => (blob ? URL.createObjectURL(blob) : null))
    .catch(() => null);
}

function fetchRecipeImage(url) {
  if (!url) return Promise.resolve(null);
  if (recipeImageCache.has(url)) return Promise.resolve(recipeImageCache.get(url));
  // Al onderweg: meelopen met dat verzoek in plaats van een tweede sturen.
  if (recipeImageInFlight.has(url)) return recipeImageInFlight.get(url);

  const bezig = (isOwnRecipeUrl(url)
    ? fetchOwnRecipePhoto(url).then(imageUrl => {
        recipeImageCache.set(url, imageUrl);
        return imageUrl;
      })
    : fetch(`${API_BASE}/api/recipe-image?url=${encodeURIComponent(url)}`, { headers: authHeaders() })
        .then(r => r.json())
        .then(d => {
          const imageUrl = d && d.imageUrl ? d.imageUrl : null;
          recipeImageCache.set(url, imageUrl);
          return imageUrl;
        })
  )
    .catch(() => null)
    .finally(() => recipeImageInFlight.delete(url));

  recipeImageInFlight.set(url, bezig);
  return bezig;
}

const PHOTO_REVEAL_MS = 200;

// Een foto pas laten zien als hij helemaal binnen is. Zonder dit verdwijnt het
// glimmende laadvlak meteen en zie je een leeg vak waarin de foto regel voor
// regel opbouwt. Nu laadt de foto ín het laadvlak (dat even groot is) en komt
// er met een korte fade overheen; daarna neemt hij de plek van het vlak over.
// Zit de foto al in het geheugen van de browser, dan staat hij er meteen.
function revealPhoto(img, placeholder, onSettled) {
  img.classList.add('photo-reveal');
  if (placeholder) {
    img.classList.add('photo-overlay');
    placeholder.appendChild(img);
  }

  const settle = () => {
    if (placeholder?.isConnected) {
      img.classList.remove('photo-overlay');
      placeholder.replaceWith(img);
    }
    onSettled?.();
  };

  if (img.complete && img.naturalWidth > 0) {
    img.classList.add('is-revealed');
    settle();
    return;
  }

  // Geen requestAnimationFrame: dat loopt niet in een verborgen tabblad, en
  // dan zou de foto onzichtbaar blijven tot je terugkomt. De img stond al
  // met opacity 0 in de pagina, dus de fade loopt ook zo.
  img.addEventListener('load', () => {
    img.classList.add('is-revealed');
    setTimeout(settle, PHOTO_REVEAL_MS + 40);
  }, { once: true });
}

// Alles behalve het laadvlak uit de cel halen; het laadvlak blijft staan tot
// de foto er overheen ligt.
function keepOnlyPlaceholder(container, placeholderSelector) {
  const placeholder = container.querySelector(placeholderSelector);
  Array.from(container.children).forEach(child => {
    if (child !== placeholder) child.remove();
  });
  return placeholder;
}

function setOverviewImage(cell, imageUrl, title) {
  const safeTitle = (title || 'Recept').trim();
  const placeholder = keepOnlyPlaceholder(cell, '.recipe-thumb-skeleton');
  cell.classList.add('is-loading');

  if (imageUrl) {
    const img = document.createElement('img');
    img.className = 'recipe-thumb';
    img.alt = safeTitle;
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
      renderImageFallback(cell);
    });
    img.src = imageUrl;
    if (!placeholder) cell.appendChild(img);
    revealPhoto(img, placeholder, () => {
      cell.classList.remove('is-loading');
      cell.classList.add('is-loaded');
    });
    return;
  }

  renderImageFallback(cell);
}

// Leidt een nette bronvermelding (de originele site) af uit een recept-URL,
// bijv. "https://www.lekkerensimpel.com/recept/..." -> "lekkerensimpel.com".
function getImageSourceLabel(rawUrl) {
  if (!rawUrl) return '';
  try {
    const host = new URL(rawUrl).hostname.replace(/^www\./i, '').trim();
    return host || '';
  } catch {
    return '';
  }
}

// Geen foto te vinden? Dan een grijs vlak met een eigen icoontje (leeg bord
// met bestek) in plaats van de tekst 'Geen foto' of een gekleurde letter.
// Eén plek voor alle kaarten en miniaturen, zodat ze er overal hetzelfde
// uitzien. De tekst blijft er voor schermlezers bij.
function photoFallbackHtml(className) {
  return `<div class="${className} photo-fallback">`
    + '<img src="icons/geen-foto.svg" alt="" class="photo-fallback-icon" aria-hidden="true" />'
    + '<span class="sr-only">Geen foto</span></div>';
}

function setResultCardImage(container, imageUrl, title) {
  const safeTitle = (title || 'Recept').trim();
  const placeholder = keepOnlyPlaceholder(container, '.recipe-card-image-skeleton');

  if (imageUrl) {
    const img = document.createElement('img');
    img.className = 'recipe-card-image';
    img.alt = safeTitle;
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
      container.innerHTML = photoFallbackHtml('recipe-card-image-fallback');
    });
    img.src = imageUrl;
    if (!placeholder) container.appendChild(img);
    revealPhoto(img, placeholder);

    // Subtiele bronvermelding onderin de foto (originele site).
    let sourceUrl = '';
    try {
      sourceUrl = container?.dataset?.url ? decodeURIComponent(container.dataset.url) : '';
    } catch {
      sourceUrl = '';
    }
    const sourceLabel = getImageSourceLabel(sourceUrl);
    if (sourceLabel) {
      const caption = document.createElement('span');
      caption.className = 'recipe-card-image-source';
      caption.textContent = `Bron: ${sourceLabel}`;
      container.appendChild(caption);
    }
    return;
  }

  container.innerHTML = photoFallbackHtml('recipe-card-image-fallback');
}

function setWeekmenuSlotImage(container, imageUrl) {
  if (!container) return;
  container.innerHTML = '';
  if (imageUrl) {
    const img = document.createElement('img');
    img.className = 'weekmenu-slot-thumb';
    img.alt = 'Receptfoto';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.src = imageUrl;
    img.addEventListener('error', () => {
      container.innerHTML = photoFallbackHtml('weekmenu-slot-thumb-fallback');
    });
    container.appendChild(img);
    return;
  }
  container.innerHTML = photoFallbackHtml('weekmenu-slot-thumb-fallback');
}

function hydrateWeekmenuImages() {
  const cells = document.querySelectorAll('.weekmenu-slot-thumb-wrap[data-url]');
  cells.forEach(cell => {
    const url = decodeURIComponent(cell.dataset.url || '');
    fetchRecipeImage(url).then(imageUrl => setWeekmenuSlotImage(cell, imageUrl));
  });
}

function setWeekmenuSearchImage(container, imageUrl) {
  if (!container) return;
  container.innerHTML = '';
  if (imageUrl) {
    const img = document.createElement('img');
    img.className = 'weekmenu-search-thumb';
    img.alt = 'Receptfoto';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.src = imageUrl;
    img.addEventListener('error', () => {
      container.innerHTML = photoFallbackHtml('weekmenu-search-thumb-fallback');
    });
    container.appendChild(img);
    return;
  }
  container.innerHTML = photoFallbackHtml('weekmenu-search-thumb-fallback');
}

function hydrateWeekmenuSearchImages() {
  const cells = document.querySelectorAll('.weekmenu-search-thumb-wrap[data-url]');
  cells.forEach(cell => {
    const url = decodeURIComponent(cell.dataset.url || '');
    fetchRecipeImage(url).then(imageUrl => setWeekmenuSearchImage(cell, imageUrl));
  });
}

function renderImageFallback(cell) {
  cell.innerHTML = photoFallbackHtml('recipe-thumb-fallback');
  cell.classList.remove('is-loading');
  cell.classList.add('is-loaded');
}

function hydrateOverviewImages() {
  const cells = document.querySelectorAll('.overview-image-cell');
  cells.forEach(cell => {
    const url = decodeURIComponent(cell.dataset.url || '');
    const title = cell.dataset.title || 'Recept';
    fetchRecipeImage(url).then(imageUrl => {
      setOverviewImage(cell, imageUrl, title);
    });
  });
}

function hydrateResultImages() {
  // Kaarten in de zoekcarrousel laden hun foto pas als ze in beeld komen
  // (zie observeSearchCarouselImages); die slaan we hier over.
  const cells = document.querySelectorAll('.result-image-cell:not(.is-lazy)');
  cells.forEach(cell => {
    const url = decodeURIComponent(cell.dataset.url || '');
    const title = cell.dataset.title || 'Recept';
    fetchRecipeImage(url).then(imageUrl => {
      setResultCardImage(cell, imageUrl, title);
    });
  });
}

/* ========= Token uit de verify-/resetlink =========
   Het inline script bovenaan index.html haalt ?token / #token en ?resetToken /
   #resetToken al uit de URL, nog vóór Umami en AdSense laden. De login-token
   staat dan al in localStorage; de resettoken pakken we hier op. */
(function pickUpResetToken() {
  try {
    // Blijft in sessionStorage tot de reset gelukt is, zodat herladen kan.
    pendingResetToken = sessionStorage.getItem('pendingResetToken');
  } catch (_err) {
    pendingResetToken = null;
  }
})();

/* -- alles leegmaken & melding wissen -- */
function resetForms() {
  document.getElementById('login-form')   .reset();
  document.getElementById('register-form').reset();
  document.getElementById('forgot-form')?.reset();
  document.getElementById('reset-form')?.reset();
  msgBox.textContent = '';
  msgBox.classList.remove('success', 'error');
}

/* ========= TABS ========= */
const tabLinks     = document.querySelectorAll('.tab-link');
const tabContents  = document.querySelectorAll('.tab-content');
const installAppBtn = document.getElementById('installAppBtn');
const installAppText = document.getElementById('installAppText');
const mobileMenuBtn = document.getElementById('mobileMenuBtn');
const mobileMenuCloseBtn = document.getElementById('mobileMenuCloseBtn');
const mobileHeaderMenu = document.getElementById('mobileHeaderMenu');
const mobileHeaderMenuLinks = document.querySelectorAll('.mobile-header-menu-link[data-target]');
const mobileInstallAppBtn = document.getElementById('mobileInstallAppBtn');
const mobileDatabaseMenuBtn = document.getElementById('mobileDatabaseMenuBtn');
const mobileActiveTabLabel = document.getElementById('mobileActiveTabLabel');
const databaseMenuBtn = document.getElementById('databaseMenuBtn');
const databaseModal = document.getElementById('databaseModal');
const closeDatabaseModal = document.getElementById('closeDatabaseModal');
const databaseBar = document.getElementById('databaseBar');
const activeDatabaseSelect = document.getElementById('activeDatabaseSelect');
const defaultDatabaseSelect = document.getElementById('defaultDatabaseSelect');
const toggleSharePanelBtn = document.getElementById('toggleSharePanelBtn');
const sharePanel = document.getElementById('sharePanel');
const shareInviteEmail = document.getElementById('shareInviteEmail');
const shareInviteBtn = document.getElementById('shareInviteBtn');
const sharePanelMsg = document.getElementById('sharePanelMsg');
const shareMembersList = document.getElementById('shareMembersList');
const shareInvitesList = document.getElementById('shareInvitesList');
const shoppingListMenuBtn = document.getElementById('shoppingListMenuBtn');
const mobileShoppingListMenuBtn = document.getElementById('mobileShoppingListMenuBtn');
const recipeSwipeModal = document.getElementById('recipeSwipeModal');
let deferredInstallPrompt = null;
let accessibleDatabases = [];
let recipeSwipeOnboardingCheckedForUserId = null;
let recipeSwipeOnboardingMarkedDone = false;

// Modals sluiten met een korte fade/schaal-uitgang in plaats van in één klap
// verdwijnen (voorheen: classList.add('hidden') meteen, dus display:none
// voordat er ook maar een frame kon spelen). 'closing' triggert de animatie
// in CSS (zie styles.css); pas als die is uitgespeeld komt 'hidden' erbij,
// precies zoals voorheen. Sneller dan het openen — de gebruiker heeft de
// beslissing al genomen, dus mag het venster meteen uit de weg zijn.
const MODAL_CLOSE_ANIMATION_MS = 160;
function hideModal(modalEl) {
  if (!modalEl || modalEl.classList.contains('hidden')) return;
  modalEl.classList.add('closing');
  setTimeout(() => {
    modalEl.classList.remove('closing');
    modalEl.classList.add('hidden');
  }, MODAL_CLOSE_ANIMATION_MS);
}

function closeMobileHeaderMenu() {
  if (!mobileHeaderMenu || !mobileMenuBtn) return;
  mobileHeaderMenu.classList.add('hidden');
  mobileHeaderMenu.setAttribute('aria-hidden', 'true');
  mobileMenuBtn.setAttribute('aria-expanded', 'false');
  document.body.classList.remove('mobile-menu-open');
  document.documentElement.classList.remove('mobile-menu-open');
  document.body.style.overflow = '';
}

// Het menu schuift over het hele scherm; de topbar komt er dan bovenop te
// liggen zodat je de hamburger ziet veranderen in een kruisje. De echte
// hoogte van de topbar geven we door, zodat de menu-inhoud er netjes
// onder begint.
function markMobileMenuOpen() {
  const topbar = document.querySelector('.topbar');
  if (topbar) {
    // Onderkant t.o.v. de bovenkant van het scherm: de balk staat zelf ook een
    // paar pixels van boven, dus alleen de hoogte is niet genoeg.
    const onderkant = Math.round(topbar.getBoundingClientRect().bottom);
    document.documentElement.style.setProperty('--topbar-height', `${onderkant}px`);
  }
  // Ook op <html>: dát is het element dat scrollt, dus alleen de body
  // vergrendelen laat de pagina (en de topbar) alsnog wegschuiven.
  document.body.classList.add('mobile-menu-open');
  document.documentElement.classList.add('mobile-menu-open');
}

mobileMenuCloseBtn?.addEventListener('click', closeMobileHeaderMenu);

// Kookboeken die al bestonden, heten in de database nog 'Gezamenlijke
// database' e.d. Bezoekers zien overal 'kookboek', dus ook hier.
function kookboekNaam(naam) {
  const n = String(naam || '').trim();
  if (!n) return 'Kookboek';
  if (/^gezamenlijke database$/i.test(n)) return 'Gezamenlijk kookboek';
  if (/^mijn persoonlijke database$/i.test(n)) return 'Mijn persoonlijke kookboek';
  return n.replace(/database/gi, 'kookboek');
}

function buildDatabaseOptionsMarkup(selectedId) {
  return accessibleDatabases.map(db => {
    let label = kookboekNaam(db.database_name);
    if (db.is_personal) label = `Persoonlijk (${db.owner_email})`;
    else if (db.owner_email) label = `${label} (${db.owner_email})`;
    return `<option value="${escapeAttr(db.owner_user_id)}" ${Number(db.owner_user_id) === Number(selectedId) ? 'selected' : ''}>${escapeHtml(label)}</option>`;
  }).join('');
}

function isMobileViewport() {
  return window.matchMedia('(max-width: 767px)').matches;
}

function getTabLabel(targetId) {
  const match = document.querySelector(`.nav-tabs a[href="${targetId}"]`);
  return (match?.textContent || '').trim();
}

function activateTab(targetId) {
  if (!targetId) return;
  const targetLink = document.querySelector(`.nav-tabs a[href="${targetId}"]`);
  const targetContent = document.querySelector(targetId);
  if (!targetLink || !targetContent) return;

  tabLinks.forEach(l => l.classList.remove('active'));
  tabContents.forEach(tc => tc.classList.remove('active'));
  mobileHeaderMenuLinks.forEach(btn => btn.classList.remove('active'));

  targetLink.classList.add('active');
  targetContent.classList.add('active');
  mobileHeaderMenuLinks.forEach(btn => {
    btn.classList.toggle('active', btn.dataset.target === targetId);
  });
  if (mobileActiveTabLabel) {
    mobileActiveTabLabel.textContent = getTabLabel(targetId);
  }

  // '#kiesRecept' is de starttab en dus wat een bezoeker (en Google, die JS
  // uitvoert) op / te zien krijgt. Die moet daarom gelijk zijn aan de <title>
  // in index.html, anders overschrijft dit de SEO-titel meteen na het laden.
  const HOME_TITLE = 'Kookkeuze – Van recept naar weekmenu en boodschappenlijst';
  const tabTitles = {
    '#kiesRecept': HOME_TITLE,
    '#voegReceptToe': 'Kookkeuze – Voeg recept toe',
    '#overzichtRecepten': 'Kookkeuze – Overzicht recepten',
    '#weekmenuPlanner': 'Kookkeuze – Weekmenu planner'
  };
  document.title = tabTitles[targetId] || HOME_TITLE;

  if (targetId === '#overzichtRecepten') fetchAllRecipes();
  if (targetId === '#weekmenuPlanner') initWeekPlanner();
  if (isMobileViewport()) {
    requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }
}

tabLinks.forEach(link => {
  link.addEventListener('click', e => {
    e.preventDefault();
    activateTab(link.getAttribute('href'));
  });
});

mobileHeaderMenuLinks.forEach(btn => {
  btn.addEventListener('click', () => {
    activateTab(btn.dataset.target);
    closeMobileHeaderMenu();
  });
});

mobileInstallAppBtn?.addEventListener('click', () => {
  closeMobileHeaderMenu();
  installAppBtn?.click();
});

mobileDatabaseMenuBtn?.addEventListener('click', () => {
  closeMobileHeaderMenu();
  databaseMenuBtn?.click();
});

mobileMenuBtn?.addEventListener('click', e => {
  e.stopPropagation();
  if (!mobileHeaderMenu) return;
  const willOpen = mobileHeaderMenu.classList.contains('hidden');
  if (willOpen) {
    markMobileMenuOpen();
    mobileHeaderMenu.classList.remove('hidden');
    mobileHeaderMenu.setAttribute('aria-hidden', 'false');
    mobileMenuBtn.setAttribute('aria-expanded', 'true');
    document.body.style.overflow = 'hidden';
    return;
  }
  closeMobileHeaderMenu();
});

document.addEventListener('click', e => {
  if (!mobileHeaderMenu || !mobileMenuBtn) return;
  if (mobileHeaderMenu.classList.contains('hidden')) return;
  if (mobileHeaderMenu.contains(e.target) || mobileMenuBtn.contains(e.target)) return;
  closeMobileHeaderMenu();
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeMobileHeaderMenu();
});

const activeTabOnLoad = document.querySelector('.tab-link.active');
if (activeTabOnLoad) activateTab(activeTabOnLoad.getAttribute('href'));

function setSharePanelMessage(text, isError = false) {
  if (!sharePanelMsg) return;
  sharePanelMsg.textContent = text || '';
  sharePanelMsg.classList.toggle('error', !!isError);
  sharePanelMsg.classList.toggle('success', !!text && !isError);
}

function renderDatabaseSelect() {
  const selectedActiveId = getActiveDatabaseOwnerId() || getFallbackDatabaseOwnerId();
  const selectedDefaultId = getPreferredDatabaseOwnerId() || getFallbackDatabaseOwnerId();
  const optionsMarkup = buildDatabaseOptionsMarkup(selectedActiveId);
  if (activeDatabaseSelect) activeDatabaseSelect.innerHTML = optionsMarkup;
  if (defaultDatabaseSelect) defaultDatabaseSelect.innerHTML = buildDatabaseOptionsMarkup(selectedDefaultId);
}

async function loadSharePanelData() {
  if (!getValidToken() || !shareMembersList || !shareInvitesList) return;
  const activeId = getActiveDatabaseOwnerId();
  const activeDb = accessibleDatabases.find(db => Number(db.owner_user_id) === Number(activeId));
  const canManage = !!activeDb?.can_manage;
  if (!canManage) {
    shareMembersList.innerHTML = '<p class="share-empty">Schakel naar een kookboek met beheerrechten om delen te beheren.</p>';
    shareInvitesList.innerHTML = '<p class="share-empty">Schakel naar een kookboek met beheerrechten om uitnodigingen te beheren.</p>';
    return;
  }

  const params = new URLSearchParams();
  appendActiveDatabaseParam(params);
  const res = await fetch(`${API_BASE}/api/databases/shares?${params.toString()}`, { headers: authHeaders() });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    shareMembersList.innerHTML = '<p class="share-empty">Kon leden niet laden.</p>';
    shareInvitesList.innerHTML = '<p class="share-empty">Kon uitnodigingen niet laden.</p>';
    return;
  }

  const members = Array.isArray(data.members) ? data.members : [];
  const invites = Array.isArray(data.invites) ? data.invites : [];

  shareMembersList.innerHTML = members.length
    ? members.map(m => `
        <div class="share-item">
          <span>${escapeHtml(m.email)}${m.role === 'admin' ? ' (beheerder)' : ''}</span>
          ${m.role === 'admin' ? '' : `<button type="button" class="danger-btn share-remove-member-btn" data-member-id="${escapeAttr(m.member_user_id)}">Intrekken</button>`}
        </div>`).join('')
    : '<p class="share-empty">Nog geen gedeelde leden.</p>';

  shareInvitesList.innerHTML = invites.length
    ? invites.map(inv => `
        <div class="share-item">
          <span>${escapeHtml(inv.invite_email)}</span>
          <button type="button" class="danger-btn share-cancel-invite-btn" data-invite-id="${escapeAttr(inv.id)}">Intrekken</button>
        </div>`).join('')
    : '<p class="share-empty">Geen openstaande uitnodigingen.</p>';
}

async function loadAccessibleDatabases() {
  if (!getValidToken()) {
    accessibleDatabases = [];
    if (databaseMenuBtn) databaseMenuBtn.classList.add('hidden');
    if (mobileDatabaseMenuBtn) mobileDatabaseMenuBtn.classList.add('hidden');
    if (shoppingListMenuBtn) shoppingListMenuBtn.classList.add('hidden');
    if (mobileShoppingListMenuBtn) mobileShoppingListMenuBtn.classList.add('hidden');
    if (sharePanel) sharePanel.classList.add('hidden');
    if (databaseModal) hideModal(databaseModal);
    return;
  }

  const res = await fetch(`${API_BASE}/api/databases`, { headers: authHeaders() });
  const list = await res.json().catch(() => []);
  accessibleDatabases = Array.isArray(list) ? list : [];
  const hasAccessToDatabase = ownerId => accessibleDatabases.some(db => Number(db.owner_user_id) === Number(ownerId));
  const fallbackOwnerId = getFallbackDatabaseOwnerId(accessibleDatabases);
  const preferredOwnerId = getPreferredDatabaseOwnerId();
  const activeOwnerId = toPositiveInt(localStorage.getItem('activeDatabaseOwnerId'));

  const resolvedPreferredOwnerId = hasAccessToDatabase(preferredOwnerId) ? preferredOwnerId : fallbackOwnerId;
  if (resolvedPreferredOwnerId) {
    setPreferredDatabaseOwnerId(resolvedPreferredOwnerId);
  }

  const resolvedActiveOwnerId = hasAccessToDatabase(activeOwnerId)
    ? activeOwnerId
    : (resolvedPreferredOwnerId || fallbackOwnerId);

  if (resolvedActiveOwnerId) {
    localStorage.setItem('activeDatabaseOwnerId', String(resolvedActiveOwnerId));
  } else {
    localStorage.removeItem('activeDatabaseOwnerId');
  }
  if (databaseMenuBtn) databaseMenuBtn.classList.toggle('hidden', accessibleDatabases.length === 0);
  if (mobileDatabaseMenuBtn) mobileDatabaseMenuBtn.classList.toggle('hidden', accessibleDatabases.length === 0);
  if (shoppingListMenuBtn) shoppingListMenuBtn.classList.toggle('hidden', accessibleDatabases.length === 0);
  if (mobileShoppingListMenuBtn) mobileShoppingListMenuBtn.classList.toggle('hidden', accessibleDatabases.length === 0);
  renderDatabaseSelect();
  await loadSharePanelData();
}

function refreshDatabaseDrivenViews() {
  fetchAllRecipes();
  renderPlannerSearchResults();
  initWeekPlanner();
}

activeDatabaseSelect?.addEventListener('change', async () => {
  localStorage.setItem('activeDatabaseOwnerId', activeDatabaseSelect.value);
  setSharePanelMessage('');
  await loadSharePanelData();
  await ensureRecipeNotesLoaded(true);
  shoppingListLoaded = false;
  shoppingListItems = [];
  if (shoppingListModal && !shoppingListModal.classList.contains('hidden')) {
    await loadShoppingList(true).then(renderShoppingList).catch(() => {});
  }
  refreshDatabaseDrivenViews();
});

defaultDatabaseSelect?.addEventListener('change', () => {
  setPreferredDatabaseOwnerId(defaultDatabaseSelect.value);
  renderDatabaseSelect();
});

toggleSharePanelBtn?.addEventListener('click', async () => {
  sharePanel?.classList.toggle('hidden');
  if (!sharePanel?.classList.contains('hidden')) {
    await loadSharePanelData();
  }
});

databaseMenuBtn?.addEventListener('click', async () => {
  if (!getValidToken()) return;
  await loadAccessibleDatabases();
  databaseModal?.classList.remove('hidden');
  loadLinkConvertState();
});

/* ========= BESTAANDE LINKS OMZETTEN =========
   Recepten die nog als link in het actieve kookboek staan alsnog omzetten
   naar eigen recepten. De server bepaalt voor welke accounts dit aanstaat en
   doet het werk op de achtergrond; hier tonen we alleen de stand. Een
   proefronde laat zien wat er zou gebeuren zonder iets te wijzigen. */
const linkConvertPanel = document.getElementById('linkConvertPanel');
const linkConvertInfo = document.getElementById('linkConvertInfo');
const linkConvertPreviewBtn = document.getElementById('linkConvertPreviewBtn');
const linkConvertStartBtn = document.getElementById('linkConvertStartBtn');
const linkConvertProgress = document.getElementById('linkConvertProgress');
const linkConvertStatus = document.getElementById('linkConvertStatus');
const linkConvertSkipped = document.getElementById('linkConvertSkipped');
let linkConvertTimer = null;
let linkConvertWasRunning = false;

function renderLinkConvertState(state) {
  if (!linkConvertPanel) return;
  linkConvertPanel.classList.toggle('hidden', !state?.allowed);
  if (!state?.allowed) return;

  const job = state.job;
  const running = !!job?.running;
  const count = Number(state.linkCount || 0);
  linkConvertInfo.textContent = count
    ? `In dit kookboek ${count === 1 ? 'staat nog 1 recept' : `staan nog ${count} recepten`} als link. Een proefronde laat zien welke omgezet kunnen worden, zonder iets te wijzigen.`
    : 'In dit kookboek staan geen recepten meer als link.';
  linkConvertPreviewBtn.disabled = running || !count;
  linkConvertStartBtn.disabled = running || !count;

  linkConvertProgress.hidden = !running;
  if (running) {
    linkConvertProgress.firstElementChild.style.width = `${job.total ? (job.done / job.total) * 100 : 0}%`;
  }

  linkConvertStatus.classList.toggle('error', !!job?.error);
  if (!job) {
    linkConvertStatus.textContent = '';
  } else if (job.error) {
    linkConvertStatus.textContent = job.error;
  } else if (running) {
    linkConvertStatus.textContent = `${job.dryRun ? 'Proefronde' : 'Omzetten'}: ${job.done} van ${job.total}${job.current ? ` · ${job.current}` : ''}`;
  } else {
    // Zonder foto: de site weigert ons de afbeelding, als link was er ook geen.
    const zonderFoto = job.withoutPhoto ? ` ${job.withoutPhoto} daarvan zonder foto.` : '';
    linkConvertStatus.textContent = job.dryRun
      ? `Proefronde klaar: ${job.converted} van ${job.total} kunnen omgezet worden.${zonderFoto} Er is niets gewijzigd.`
      : `Klaar: ${job.converted} van ${job.total} omgezet naar een eigen recept.${zonderFoto}`;
  }

  const skipped = !running && job?.skipped?.length ? job.skipped : [];
  linkConvertSkipped.innerHTML = skipped.length
    ? `<li class="link-convert-skipped-head">Blijft een link (${skipped.length}):</li>` + skipped.map(item => `
        <li><span>${escapeHtml(item.title || item.url)}</span><em>${escapeHtml(item.reason || '')}</em></li>`).join('')
    : '';

  // Net klaar met echt omzetten: de lijsten op de pagina laten meekomen.
  if (linkConvertWasRunning && !running && job && !job.dryRun) {
    if (typeof fetchAllRecipes === 'function') fetchAllRecipes();
    if (typeof loadPlannerRecipes === 'function') loadPlannerRecipes().catch(() => {});
  }
  linkConvertWasRunning = running;

  clearTimeout(linkConvertTimer);
  if (running && !databaseModal?.classList.contains('hidden')) {
    linkConvertTimer = setTimeout(loadLinkConvertState, 2000);
  }
}

async function loadLinkConvertState() {
  if (!linkConvertPanel || !getValidToken()) return;
  try {
    const params = new URLSearchParams();
    appendActiveDatabaseParam(params);
    const res = await fetch(`${API_BASE}/api/recipes/convert-links?${params.toString()}`, { headers: authHeaders() });
    if (!res.ok) return;
    renderLinkConvertState(await res.json());
  } catch (_err) {
    /* geen verbinding: het paneel blijft zoals het was */
  }
}

async function startLinkConvert(dryRun) {
  if (!dryRun) {
    const ok = await openConfirmModal({
      title: 'Links omzetten naar eigen recepten?',
      message: 'Recepten die volledig uit te lezen zijn krijgen hun ingrediënten, bereiding en foto in Kookkeuze. De originele link blijft als bron bij het recept staan. De rest blijft een link.',
      confirmLabel: 'Omzetten',
      cancelLabel: 'Annuleer'
    });
    if (!ok) return;
  }
  linkConvertPreviewBtn.disabled = true;
  linkConvertStartBtn.disabled = true;
  try {
    const res = await fetch(`${API_BASE}/api/recipes/convert-links`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(withActiveDatabaseBody({ dryRun }))
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      linkConvertStatus.textContent = data.error || 'Starten lukte niet.';
      linkConvertStatus.classList.add('error');
    }
  } catch (_err) {
    linkConvertStatus.textContent = 'Geen verbinding met de server. Probeer het later nog eens.';
    linkConvertStatus.classList.add('error');
  }
  loadLinkConvertState();
}

linkConvertPreviewBtn?.addEventListener('click', () => startLinkConvert(true));
linkConvertStartBtn?.addEventListener('click', () => startLinkConvert(false));
// Een ander kookboek gekozen: de stand hoort bij dat kookboek.
document.getElementById('activeDatabaseSelect')?.addEventListener('change', () => setTimeout(loadLinkConvertState, 300));

closeDatabaseModal?.addEventListener('click', () => {
  hideModal(databaseModal);
});

databaseModal?.addEventListener('click', e => {
  if (e.target === databaseModal) hideModal(databaseModal);
});

shareInviteBtn?.addEventListener('click', async () => {
  const email = String(shareInviteEmail?.value || '').trim().toLowerCase();
  if (!email) {
    setSharePanelMessage('Vul een e-mailadres in.', true);
    return;
  }

  const res = await fetch(`${API_BASE}/api/databases/invite`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(withActiveDatabaseBody({ email }))
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    setSharePanelMessage(data.error || 'Uitnodigen mislukt.', true);
    return;
  }
  setSharePanelMessage(data.message || 'Uitnodiging verstuurd.');
  if (shareInviteEmail) shareInviteEmail.value = '';
  await loadAccessibleDatabases();
});

sharePanel?.addEventListener('click', async e => {
  const removeMemberBtn = e.target.closest('.share-remove-member-btn');
  if (removeMemberBtn) {
    const memberId = removeMemberBtn.dataset.memberId;
    const params = new URLSearchParams();
    appendActiveDatabaseParam(params);
    await fetch(`${API_BASE}/api/databases/members/${memberId}?${params.toString()}`, {
      method: 'DELETE',
      headers: authHeaders()
    });
    await loadAccessibleDatabases();
    return;
  }

  const cancelInviteBtn = e.target.closest('.share-cancel-invite-btn');
  if (cancelInviteBtn) {
    const inviteId = cancelInviteBtn.dataset.inviteId;
    const params = new URLSearchParams();
    appendActiveDatabaseParam(params);
    await fetch(`${API_BASE}/api/databases/invites/${inviteId}?${params.toString()}`, {
      method: 'DELETE',
      headers: authHeaders()
    });
    await loadSharePanelData();
  }
});

/* ========= RECEPTEN SWIPEN =========
   Bij een nieuw account (en via 'Recepten ontdekken') krijg je een stapel
   startrecepten, zoals bij Tinder: naar rechts slepen of op het vinkje is
   toevoegen, naar links of op het kruis is overslaan. Elk geliket recept gaat
   meteen naar de database; met 'Ik heb genoeg' stop je wanneer je wilt. */
const recipeSwipeStack = document.getElementById('recipeSwipeStack');
const recipeSwipeTitle = document.getElementById('recipeSwipeTitle');
const recipeSwipeSub = document.getElementById('recipeSwipeSub');
const recipeSwipeActions = document.getElementById('recipeSwipeActions');
const recipeSwipeNopeBtn = document.getElementById('recipeSwipeNopeBtn');
const recipeSwipeLikeBtn = document.getElementById('recipeSwipeLikeBtn');
const recipeSwipeDoneBtn = document.getElementById('recipeSwipeDoneBtn');
const closeRecipeSwipeModalBtn = document.getElementById('closeRecipeSwipeModal');

let swipeDeck = [];
let swipeIndex = 0;
let swipeLikedCount = 0;
let swipeBusy = false;
let swipeFromOnboarding = false;
const swipePendingSaves = new Set();

const SWIPE_TIME_LABELS = {
  'Onder de 30 minuten': '< 30 min',
  '30 - 45 minuten': '30-45 min',
  '45 minuten - 1 uur': '45-60 min',
  '1 - 2 uur': '1-2 uur',
  'langer dan 2 uur': '2+ uur'
};

function swipeCourseLabel(recipe) {
  if (recipe.meal_category === 'Hoofdgerecht') return 'Avondeten';
  if (recipe.meal_category === 'Dessert') return 'Toetje';
  return 'Lunch';
}

function swipePrefersReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

async function markRecipeSwipeOnboardingComplete() {
  if (!getValidToken() || recipeSwipeOnboardingMarkedDone) return;
  recipeSwipeOnboardingMarkedDone = true;
  await fetch(`${API_BASE}/api/recipe-packs/onboarding-complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() }
  }).catch(() => {});
}

async function fetchSwipeDeck() {
  const params = new URLSearchParams();
  appendActiveDatabaseParam(params);
  const res = await fetch(`${API_BASE}/api/swipe-recipes?${params.toString()}`, { headers: authHeaders() });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !Array.isArray(data.recipes)) return null;
  return data.recipes;
}

// Foto van een kaart: van de server meegegeven als die hem al kende, anders
// via dezelfde route als de rest van de app. null = geen foto te vinden.
function getSwipeRecipeImage(recipe) {
  if (recipe.image_url !== undefined) return Promise.resolve(recipe.image_url);
  return fetchRecipeImage(recipe.url).then(imageUrl => {
    recipe.image_url = imageUrl || null;
    return recipe.image_url;
  });
}

// De foto's van de volgende kaarten alvast laden, zodat ze er bij het swipen
// meteen staan.
function prefetchSwipeImages() {
  swipeDeck.slice(swipeIndex + 2, swipeIndex + 5).forEach(recipe => {
    getSwipeRecipeImage(recipe).then(src => {
      if (src) {
        const img = new Image();
        img.referrerPolicy = 'no-referrer';
        img.src = src;
      }
    });
  });
}

function createSwipeCard(recipe) {
  const card = document.createElement('article');
  card.className = 'swipe-card';
  const time = SWIPE_TIME_LABELS[recipe.time_required] || '';
  const chips = [
    time ? `<span class="swipe-chip"><img src="icons/tijd.svg" alt="" />${escapeHtml(time)}</span>` : '',
    recipe.calories ? `<span class="swipe-chip"><img src="icons/kcal.svg" alt="" />${Number(recipe.calories)} kcal</span>` : ''
  ].join('');
  card.innerHTML = `
    <div class="swipe-card-photo">
      <span class="swipe-stamp is-like" aria-hidden="true">Toevoegen</span>
      <span class="swipe-stamp is-nope" aria-hidden="true">Overslaan</span>
    </div>
    <div class="swipe-card-body">
      <p class="swipe-card-kicker">${escapeHtml(swipeCourseLabel(recipe))} · ${escapeHtml(recipe.dish_type || '')}</p>
      <h4 class="swipe-card-title">${escapeHtml(recipe.title)}</h4>
      <div class="swipe-card-meta">
        ${chips}
      </div>
    </div>
  `;

  const photo = card.querySelector('.swipe-card-photo');
  getSwipeRecipeImage(recipe).then(src => {
    if (!src) {
      photo.classList.add('is-empty');
      return;
    }
    const img = document.createElement('img');
    img.className = 'swipe-card-img';
    img.alt = '';
    img.draggable = false;
    img.referrerPolicy = 'no-referrer';
    img.decoding = 'async';
    img.addEventListener('load', () => photo.classList.add('is-loaded'), { once: true });
    img.addEventListener('error', () => {
      img.remove();
      photo.classList.add('is-empty');
    }, { once: true });
    img.src = src;
    photo.prepend(img);
  });

  attachSwipeDrag(card);
  return card;
}

function setSwipeDragVisual(card, dx, dy) {
  const width = card.offsetWidth || 320;
  const strength = Math.min(Math.abs(dx) / (width * 0.3), 1);
  card.style.transform = `translate(${dx}px, ${dy * 0.25}px) rotate(${dx * 0.05}deg)`;
  card.style.setProperty('--like', dx > 0 ? strength : 0);
  card.style.setProperty('--nope', dx < 0 ? strength : 0);
  recipeSwipeStack?.style.setProperty('--drag', strength);
}

function attachSwipeDrag(card) {
  let pointerId = null;
  let startX = 0;
  let startY = 0;
  let dx = 0;
  let dy = 0;
  let lastX = 0;
  let lastT = 0;
  let velocity = 0;

  card.addEventListener('pointerdown', e => {
    if (swipeBusy || pointerId !== null || e.button > 0) return;
    if (!card.classList.contains('is-top') || e.target.closest('a, button')) return;
    pointerId = e.pointerId;
    startX = lastX = e.clientX;
    startY = e.clientY;
    dx = dy = velocity = 0;
    lastT = performance.now();
    card.setPointerCapture(pointerId);
    card.classList.remove('is-hint');
    card.classList.add('is-dragging');
  });

  card.addEventListener('pointermove', e => {
    if (e.pointerId !== pointerId) return;
    dx = e.clientX - startX;
    dy = e.clientY - startY;
    const now = performance.now();
    if (now - lastT > 0) velocity = (e.clientX - lastX) / (now - lastT);
    lastX = e.clientX;
    lastT = now;
    setSwipeDragVisual(card, dx, dy);
  });

  const release = e => {
    if (e.pointerId !== pointerId) return;
    pointerId = null;
    card.classList.remove('is-dragging');
    const width = card.offsetWidth || 320;
    // Een snelle veeg telt ook, maar niet een klein tikje opzij.
    const flick = Math.abs(velocity) > 0.6 && Math.abs(dx) > 70 && Math.sign(velocity) === Math.sign(dx);
    if (Math.abs(dx) > width * 0.3 || flick) {
      commitSwipe(dx > 0 ? 'like' : 'nope', { dy });
      return;
    }
    // Niet ver genoeg: terugveren naar het midden.
    card.style.transform = '';
    card.style.setProperty('--like', 0);
    card.style.setProperty('--nope', 0);
    recipeSwipeStack?.style.setProperty('--drag', 0);
  };
  card.addEventListener('pointerup', release);
  card.addEventListener('pointercancel', release);
}

function flyOutSwipeCard(card, direction, dy = 0) {
  const sign = direction === 'like' ? 1 : -1;
  card.style.setProperty(direction === 'like' ? '--like' : '--nope', 1);
  if (swipePrefersReducedMotion()) return Promise.resolve();
  card.classList.add('is-leaving');
  const x = sign * (window.innerWidth / 2 + card.offsetWidth * 1.2);
  card.style.transform = `translate(${x}px, ${dy * 0.25 + 40}px) rotate(${sign * 22}deg)`;
  return new Promise(resolve => setTimeout(resolve, 300));
}

function saveSwipeLike(recipe) {
  const save = fetch(`${API_BASE}/api/swipe-recipes/like`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(withActiveDatabaseBody({ id: recipe.id }))
  })
    .then(res => {
      if (!res.ok) throw new Error('like mislukt');
    })
    .catch(() => {
      swipeLikedCount = Math.max(0, swipeLikedCount - 1);
      showRecipeAddedToast(`"${recipe.title}" toevoegen mislukt.`, 'error');
    })
    .finally(() => swipePendingSaves.delete(save));
  swipePendingSaves.add(save);
}

// Zet de kaart achter de bovenste klaar, zodat er altijd een volgende
// zichtbaar is terwijl je sleept.
function fillSwipeStack() {
  if (!recipeSwipeStack) return;
  let top = recipeSwipeStack.querySelector('.swipe-card.is-top');
  if (!top) {
    const next = recipeSwipeStack.querySelector('.swipe-card.is-behind');
    if (next) {
      next.classList.remove('is-behind');
      next.classList.add('is-top');
      top = next;
    } else if (swipeDeck[swipeIndex]) {
      top = createSwipeCard(swipeDeck[swipeIndex]);
      top.classList.add('is-top');
      recipeSwipeStack.appendChild(top);
    }
  }
  if (top) top.setAttribute('aria-label', swipeDeck[swipeIndex]?.title || '');
  if (!recipeSwipeStack.querySelector('.swipe-card.is-behind') && swipeDeck[swipeIndex + 1]) {
    const behind = createSwipeCard(swipeDeck[swipeIndex + 1]);
    behind.classList.add('is-behind');
    behind.setAttribute('aria-hidden', 'true');
    recipeSwipeStack.prepend(behind);
  }
  recipeSwipeStack.querySelector('.swipe-card.is-top')?.removeAttribute('aria-hidden');
  recipeSwipeStack.style.setProperty('--drag', 0);
  prefetchSwipeImages();
}

async function commitSwipe(direction, options = {}) {
  if (swipeBusy) return;
  const recipe = swipeDeck[swipeIndex];
  const card = recipeSwipeStack?.querySelector('.swipe-card.is-top');
  if (!recipe || !card) return;
  swipeBusy = true;
  setSwipeButtonsDisabled(true);
  card.classList.remove('is-hint');

  if (direction === 'like') {
    swipeLikedCount += 1;
    saveSwipeLike(recipe);
  }

  // Tijdens het wegvliegen groeit de volgende kaart alvast naar voren.
  recipeSwipeStack.style.setProperty('--drag', 1);
  await flyOutSwipeCard(card, direction, options.dy || 0);
  card.remove();
  swipeIndex += 1;

  if (swipeIndex >= swipeDeck.length) {
    renderSwipeFinished();
  } else {
    fillSwipeStack();
  }
  swipeBusy = false;
  setSwipeButtonsDisabled(swipeIndex >= swipeDeck.length);
}

function setSwipeButtonsDisabled(disabled) {
  if (recipeSwipeNopeBtn) recipeSwipeNopeBtn.disabled = disabled;
  if (recipeSwipeLikeBtn) recipeSwipeLikeBtn.disabled = disabled;
}

function renderSwipeFinished() {
  if (!recipeSwipeStack) return;
  const n = swipeLikedCount;
  recipeSwipeStack.innerHTML = `
    <div class="swipe-finished">
      <img src="icons/check.svg" alt="" class="swipe-finished-icon" />
      <h4>Dat waren ze allemaal!</h4>
      <p>${n === 1 ? '1 recept' : `${n} recepten`} toegevoegd aan je kookboek.</p>
    </div>
  `;
  recipeSwipeActions?.classList.add('hidden');
  if (recipeSwipeDoneBtn) {
    recipeSwipeDoneBtn.textContent = 'Naar de app';
    recipeSwipeDoneBtn.classList.add('is-primary');
  }
}

async function finishRecipeSwipe() {
  if (!recipeSwipeModal || recipeSwipeModal.classList.contains('hidden')) return;
  hideModal(recipeSwipeModal);
  recipeSwipeModal.setAttribute('aria-hidden', 'true');
  const wasOnboarding = swipeFromOnboarding;
  swipeFromOnboarding = false;
  if (wasOnboarding) activateTab('#kiesRecept');

  // Even wachten tot de laatste likes binnen zijn, anders mist de lijst ze.
  await Promise.allSettled([...swipePendingSaves]);
  if (swipeLikedCount > 0) {
    showRecipeAddedToast(swipeLikedCount === 1 ? '1 recept toegevoegd' : `${swipeLikedCount} recepten toegevoegd`);
    fetchAllRecipes();
    renderPlannerSearchResults();
  }
}

async function openRecipeSwipeFlow(options = {}) {
  if (!getValidToken() || !recipeSwipeModal) return;
  const { fromOnboarding = false } = options;
  if (fromOnboarding) await markRecipeSwipeOnboardingComplete();

  const deck = await fetchSwipeDeck();
  if (!deck) {
    showRecipeAddedToast('Kon de recepten niet ophalen.', 'error');
    return;
  }
  if (!deck.length) {
    showRecipeAddedToast('Je hebt alle startrecepten al.');
    return;
  }

  swipeFromOnboarding = !!fromOnboarding;
  swipeDeck = deck;
  swipeIndex = 0;
  swipeLikedCount = 0;
  swipeBusy = false;

  if (recipeSwipeTitle) recipeSwipeTitle.textContent = fromOnboarding ? 'Kies je eerste recepten' : 'Recepten ontdekken';
  if (recipeSwipeSub) recipeSwipeSub.textContent = 'Swipe naar rechts om toe te voegen, naar links om over te slaan.';
  if (recipeSwipeDoneBtn) {
    recipeSwipeDoneBtn.textContent = 'Ik heb genoeg, naar de app';
    recipeSwipeDoneBtn.classList.remove('is-primary');
  }
  recipeSwipeActions?.classList.remove('hidden');
  setSwipeButtonsDisabled(false);
  if (recipeSwipeStack) recipeSwipeStack.innerHTML = '';

  recipeSwipeModal.classList.remove('hidden');
  recipeSwipeModal.setAttribute('aria-hidden', 'false');
  fillSwipeStack();

  // Bij de eerste keer even laten zien dat de kaart heen en weer kan.
  if (fromOnboarding && !swipePrefersReducedMotion()) {
    recipeSwipeStack?.querySelector('.swipe-card.is-top')?.classList.add('is-hint');
  }
}

async function maybeStartRecipeSwipeOnboarding() {
  const token = getValidToken();
  if (!token) return;
  const userId = getCurrentUserId();
  if (!userId || recipeSwipeOnboardingCheckedForUserId === userId) return;
  recipeSwipeOnboardingCheckedForUserId = userId;
  recipeSwipeOnboardingMarkedDone = false;

  try {
    const res = await fetch(`${API_BASE}/api/recipe-packs/onboarding-status`, {
      headers: authHeaders()
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return;
    if (data.shouldShow) {
      await openRecipeSwipeFlow({ fromOnboarding: true });
    } else if (data.seen) {
      recipeSwipeOnboardingMarkedDone = true;
    }
  } catch (_err) {
    // onboarding check is best effort
  }
}

recipeSwipeNopeBtn?.addEventListener('click', () => commitSwipe('nope'));
recipeSwipeLikeBtn?.addEventListener('click', () => commitSwipe('like'));
recipeSwipeDoneBtn?.addEventListener('click', finishRecipeSwipe);
closeRecipeSwipeModalBtn?.addEventListener('click', finishRecipeSwipe);
document.addEventListener('keydown', e => {
  if (!recipeSwipeModal || recipeSwipeModal.classList.contains('hidden')) return;
  if (e.key === 'ArrowRight') { e.preventDefault(); commitSwipe('like'); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); commitSwipe('nope'); }
  else if (e.key === 'Escape') finishRecipeSwipe();
});

/* ========= FILTERS & ZOEKEN (TAB 1) ========= */
const dishTypeSelect      = document.getElementById('dishType');
const mealCategorySelect  = document.getElementById('mealCategory');
const mealTypeSelect      = document.getElementById('mealType');
const timeRequiredSelect  = document.getElementById('timeRequired');
const calorieRangeSelect  = document.getElementById('calorieRange');
const resultDiv           = document.getElementById('result');
const recipeFinderTitle   = document.getElementById('recipeFinderTitle');
const recipeFinderSubtitle = document.getElementById('recipeFinderSubtitle');
const recipeSourceSwitch  = document.querySelector('.recipe-source-switch');
const recipeSourceSwitchButtons = Array.from(document.querySelectorAll('[data-recipe-source-mode]'));
let recipeSourceMode = 'database';
// Recept dat bij de eerstvolgende internetzoekopdracht bovenaan moet staan:
// het recept dat iemand op een SEO-pagina aanklikte (zie applyFiltersFromUrl).
let pinnedInternetRecipeUrl = null;
const recipeFinderSubtitles = {
  database: 'Uit je eigen recepten',
  internet: 'Uit recepten van bekende receptensites'
};

function getSelectedValues(select) {
  if (!select) return [];
  if (select._multiSelectApi) return select._multiSelectApi.getValues();
  if (select.value) return [select.value];
  return [];
}

function extractSelectedOptions(options, rawValue) {
  const text = String(rawValue || '').trim();
  if (!text) return [];
  return options.filter(opt =>
    text === opt ||
    text.startsWith(`${opt}, `) ||
    text.endsWith(`, ${opt}`) ||
    text.includes(`, ${opt}, `)
  );
}

function setMultiSelectValues(selectId, values) {
  const select = document.getElementById(selectId);
  if (!select) return;
  const normalized = Array.isArray(values) ? values.filter(Boolean) : (values ? [values] : []);
  if (select._multiSelectApi) {
    select._multiSelectApi.setValues(normalized);
    return;
  }
  Array.from(select.options).forEach(option => {
    option.selected = normalized.includes(option.value || option.textContent.trim());
  });
}

function createMultiSelect(select, placeholderLabel) {
  if (!select) return;
  const optionItems = Array.from(select.options).filter(opt => {
    const text = (opt.value || opt.textContent || '').trim();
    return text && text !== placeholderLabel && text !== 'maak een keuze';
  });
  if (optionItems.length === 0) return;
  const initiallySelected = optionItems
    .filter(opt => opt.selected)
    .map(opt => (opt.value || opt.textContent || '').trim());

  const wrapper = document.createElement('div');
  wrapper.className = 'multi-select';

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'multi-select-trigger';
  trigger.setAttribute('aria-expanded', 'false');

  const triggerText = document.createElement('span');
  triggerText.className = 'multi-select-text';
  triggerText.textContent = placeholderLabel;

  const triggerIcon = document.createElement('i');
  triggerIcon.className = 'fas fa-chevron-down multi-select-chevron';

  trigger.appendChild(triggerText);
  trigger.appendChild(triggerIcon);

  const menu = document.createElement('div');
  menu.className = 'multi-select-menu';

  function updateLabel() {
    const selected = optionItems.filter(opt => opt.selected).map(opt => (opt.value || opt.textContent || '').trim());
    if (selected.length === 0) {
      triggerText.textContent = placeholderLabel;
      return;
    }
    triggerText.textContent = selected.join(', ');
  }

  optionItems.forEach(opt => {
    const value = (opt.value || opt.textContent || '').trim();
    const item = document.createElement('label');
    item.className = 'multi-select-option';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = !!opt.selected;

    const text = document.createElement('span');
    text.textContent = value;

    checkbox.addEventListener('change', () => {
      opt.selected = checkbox.checked;
      updateLabel();
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });

    item.appendChild(checkbox);
    item.appendChild(text);
    menu.appendChild(item);
  });

  trigger.addEventListener('click', e => {
    e.stopPropagation();
    document.querySelectorAll('.multi-select.open').forEach(node => {
      if (node !== wrapper) node.classList.remove('open');
    });
    wrapper.classList.toggle('open');
    trigger.setAttribute('aria-expanded', wrapper.classList.contains('open') ? 'true' : 'false');
  });

  wrapper.appendChild(trigger);
  wrapper.appendChild(menu);

  select.classList.add('multi-select-native');
  select.multiple = true;
  Array.from(select.options).forEach(opt => { opt.selected = false; });
  optionItems.forEach(opt => {
    const value = (opt.value || opt.textContent || '').trim();
    if (initiallySelected.includes(value)) opt.selected = true;
  });
  select.after(wrapper);

  select._multiSelectApi = {
    getValues: () => optionItems.filter(opt => opt.selected).map(opt => (opt.value || opt.textContent || '').trim()),
    setValues: values => {
      const selected = new Set(values);
      Array.from(select.options).forEach(opt => { opt.selected = false; });
      optionItems.forEach((opt, idx) => {
        opt.selected = selected.has((opt.value || opt.textContent || '').trim());
        const checkbox = menu.children[idx]?.querySelector('input');
        if (checkbox) checkbox.checked = !!opt.selected;
      });
      updateLabel();
      select.dispatchEvent(new Event('change', { bubbles: true }));
    },
    clear: () => {
      Array.from(select.options).forEach(opt => { opt.selected = false; });
      optionItems.forEach((opt, idx) => {
        opt.selected = false;
        const checkbox = menu.children[idx]?.querySelector('input');
        if (checkbox) checkbox.checked = false;
      });
      updateLabel();
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  };

  updateLabel();
}

[
  [dishTypeSelect, 'Soort gerecht'],
  [mealCategorySelect, 'Menugang'],
  [mealTypeSelect, 'Doel gerecht'],
  [timeRequiredSelect, 'Tijd'],
  [calorieRangeSelect, 'Calorieën'],
  [document.getElementById('dishTypeNew'), 'Soort gerecht'],
  [document.getElementById('mealCategoryNew'), 'Menugang'],
  [document.getElementById('mealTypeNew'), 'Doel gerecht'],
  [document.getElementById('timeRequiredNew'), 'Tijd'],
  [document.getElementById('ownDishType'), 'Soort gerecht'],
  [document.getElementById('ownMealCategory'), 'Menugang'],
  [document.getElementById('ownMealType'), 'Doel gerecht'],
  [document.getElementById('ownTimeRequired'), 'Tijd']
].forEach(([select, placeholder]) => createMultiSelect(select, placeholder));

document.addEventListener('click', e => {
  document.querySelectorAll('.multi-select.open').forEach(node => {
    if (!node.contains(e.target)) node.classList.remove('open');
  });
});

function setRecipeSourceMode(mode) {
  recipeSourceMode = mode === 'internet' ? 'internet' : 'database';
  if (recipeFinderTitle) {
    recipeFinderTitle.textContent = 'WAT ETEN WE VANDAAG?';
  }
  if (recipeFinderSubtitle) {
    recipeFinderSubtitle.textContent = recipeFinderSubtitles[recipeSourceMode] || recipeFinderSubtitles.database;
    recipeFinderSubtitle.classList.remove('hidden');
  }
  if (recipeSourceSwitch) {
    recipeSourceSwitch.dataset.activeMode = recipeSourceMode;
  }

  recipeSourceSwitchButtons.forEach(btn => {
    const isActive = btn.dataset.recipeSourceMode === recipeSourceMode;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
  });

  closeAllRecipeExportMenus();
  resultDiv.innerHTML = '';
}

function buildRecipeToolParams({ includeSearch = true, includeDatabase = false } = {}) {
  const params = new URLSearchParams();
  getSelectedValues(dishTypeSelect).forEach(v => params.append('dish_type', v));
  getSelectedValues(mealCategorySelect).forEach(v => params.append('meal_category', v));
  getSelectedValues(mealTypeSelect).forEach(v => params.append('meal_type', v));
  getSelectedValues(timeRequiredSelect).forEach(v => params.append('time_required', v));
  getSelectedValues(calorieRangeSelect).forEach(v => params.append('calorieRange', v));

  if (includeSearch) {
    const searchTerm = document.getElementById('searchTerm').value.trim();
    if (searchTerm) params.append('search', searchTerm);
  }

  if (includeDatabase) {
    appendActiveDatabaseParam(params);
  }

  return params;
}

function getInternetRecipePayloadFromElement(element) {
  if (!element) return null;
  const recipeUrl = decodeURIComponent(element.dataset.recipeUrl || '').trim();
  const recipeTitle = (element.dataset.recipeTitle || 'Recept').trim();
  if (!recipeUrl || !recipeTitle) return null;

  const rawCalories = String(element.dataset.recipeCalories || '').trim();
  const parsedCalories = rawCalories === '' ? null : Number(rawCalories);

  return {
    title: recipeTitle,
    url: recipeUrl,
    dish_type: (element.dataset.recipeDishType || '').trim() || null,
    meal_category: (element.dataset.recipeMealCategory || '').trim() || null,
    meal_type: (element.dataset.recipeMealType || '').trim() || null,
    time_required: (element.dataset.recipeTimeRequired || '').trim() || null,
    calories: Number.isFinite(parsedCalories) ? parsedCalories : null
  };
}

let _saveInternetRecipePending = null; // { recipe, onConfirm }


function initSirMultiSelects() {
  ['sirDishType', 'sirMealCategory', 'sirMealType'].forEach(id => {
    const el = document.getElementById(id);
    if (!el || el._multiSelectApi) return;
    createMultiSelect(el, el.dataset.placeholder || 'Kies...');
  });
}

function openSaveInternetRecipeModal(recipe, onConfirm) {
  if (!recipe) return;
  const modal = document.getElementById('saveInternetRecipeModal');
  if (!modal) return;

  _saveInternetRecipePending = { recipe, onConfirm };

  document.getElementById('saveInternetRecipeModalTitle').textContent = recipe.title || 'Recept';

  initSirMultiSelects();

  const toArray = val => val ? val.split(',').map(v => v.trim()).filter(Boolean) : [];
  document.getElementById('sirDishType')?._multiSelectApi?.setValues(toArray(recipe.dish_type));
  document.getElementById('sirMealCategory')?._multiSelectApi?.setValues(toArray(recipe.meal_category));
  document.getElementById('sirMealType')?._multiSelectApi?.setValues(toArray(recipe.meal_type));

  const timeEl = document.getElementById('sirTimeRequired');
  if (timeEl) timeEl.value = recipe.time_required || '';
  const calEl = document.getElementById('sirCalories');
  if (calEl) calEl.value = recipe.calories != null ? recipe.calories : '';

  modal.classList.remove('hidden');
  modal.setAttribute('aria-hidden', 'false');
}

function closeSaveInternetRecipeModal() {
  const modal = document.getElementById('saveInternetRecipeModal');
  hideModal(modal);
  modal?.setAttribute('aria-hidden', 'true');
  _saveInternetRecipePending = null;
}

document.getElementById('closeSaveInternetRecipeModal')?.addEventListener('click', closeSaveInternetRecipeModal);
document.getElementById('closeSaveInternetRecipeModalBtn')?.addEventListener('click', closeSaveInternetRecipeModal);
document.getElementById('saveInternetRecipeModal')?.addEventListener('click', e => {
  if (e.target === document.getElementById('saveInternetRecipeModal')) closeSaveInternetRecipeModal();
});

document.getElementById('saveInternetRecipeConfirmBtn')?.addEventListener('click', async () => {
  if (!_saveInternetRecipePending) return;
  const { recipe: original, onConfirm } = _saveInternetRecipePending;
  const calRaw = document.getElementById('sirCalories')?.value;
  const getSirValues = id => {
    const el = document.getElementById(id);
    const vals = el?._multiSelectApi?.getValues() || [];
    return vals.length ? vals.join(', ') : null;
  };
  const filledRecipe = {
    ...original,
    dish_type: getSirValues('sirDishType'),
    meal_category: getSirValues('sirMealCategory'),
    meal_type: getSirValues('sirMealType'),
    time_required: document.getElementById('sirTimeRequired')?.value || null,
    calories: calRaw !== '' && calRaw != null ? Number(calRaw) : null
  };
  closeSaveInternetRecipeModal();
  await onConfirm(filledRecipe);
});

async function ensureInternetRecipeSaved(recipe) {
  if (!recipe) return null;
  if (!ensureLoggedInOrNotify(resultDiv)) return null;

  const res = await fetch(`${API_BASE}/api/recipes/import-external`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(withActiveDatabaseBody(recipe))
  });
  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    showRecipeAddedToast(data.error || 'Recept toevoegen mislukt.', 'error');
    return null;
  }

  if (typeof fetchAllRecipes === 'function') fetchAllRecipes();
  if (typeof loadPlannerRecipes === 'function') loadPlannerRecipes().catch(() => {});

  return {
    id: Number(data.id) > 0 ? Number(data.id) : null,
    // Een overgenomen recept heeft een eigen adres gekregen.
    url: data.url || null,
    alreadyExists: !!data.already_exists
  };
}

recipeSourceSwitchButtons.forEach(btn => {
  btn.addEventListener('click', () => {
    const nextMode = btn.dataset.recipeSourceMode === 'internet' ? 'internet' : 'database';
    if (nextMode === recipeSourceMode) return;
    setRecipeSourceMode(nextMode);
  });
});

setRecipeSourceMode(recipeSourceMode);

/* — Zoekknop — */
// Zoeken loopt via het formulier: Enter (of 'zoek' op het telefoontoetsenbord),
// de knop en searchBtn.click() vanuit andere code komen allemaal hier uit.
document.getElementById('finderSearchForm')?.addEventListener('submit', e => {
  e.preventDefault();
  document.getElementById('searchTerm')?.blur();
  runRecipeSearch();
});

async function runRecipeSearch() {
  if (recipeSourceMode === 'internet') {
    if (getValidToken()) await ensureRecipeNotesLoaded();
    const params = buildRecipeToolParams({ includeSearch: true, includeDatabase: false });
    if (pinnedInternetRecipeUrl) {
      params.append('pin', pinnedInternetRecipeUrl);
      pinnedInternetRecipeUrl = null;
    }
    const qs = params.toString();
    fetch(`${API_BASE}/api/internet-recipes?` + qs, {
      cache: 'no-store'
    })
      .then(r => r.json())
      .then(d => {
        if (!Array.isArray(d) || d.length === 0) {
          resultDiv.innerHTML = '<p>Geen resultaten gevonden.</p>';
        } else {
          showRecipes(d, { mode: 'internet' });
        }
      })
      .catch(err => {
        console.error(err);
        resultDiv.innerHTML = '<p>Er ging iets fout bij het ophalen van recepten.</p>';
      });
    return;
  }

  // Guests mogen de demo-database doorzoeken; notities vergen wel een account.
  if (getValidToken()) await ensureRecipeNotesLoaded();
  const params = buildRecipeToolParams({ includeSearch: true, includeDatabase: true });
  const qs = params.toString();
  fetch(`${API_BASE}/api/recipes?` + qs, {
    headers: authHeaders() // ✅ JWT meesturen
  })
    .then(r => r.json())
    .then(showRecipes)
    .catch(console.error);
}

/* — Random recept — */
// Eén plek voor het trekken van een random recept, zodat de knop onder de
// filters en het swipen in de popup gegarandeerd hetzelfde doen. Geeft
// { recipe, options }, { empty } of { error } terug en toont zelf niets.
async function fetchRandomRecipe() {
  const isInternet = recipeSourceMode === 'internet';
  try {
    // Guests mogen een random recept uit de demo-database opvragen.
    if (getValidToken()) await ensureRecipeNotesLoaded();
    const params = buildRecipeToolParams({ includeSearch: false, includeDatabase: !isInternet });
    const qs = params.toString();
    const res = isInternet
      ? await fetch(`${API_BASE}/api/internet-recipe-random?` + qs, { cache: 'no-store' })
      : await fetch(`${API_BASE}/api/recipes/random?` + qs, { headers: authHeaders() });
    const d = await res.json();

    if (!d || d.message === 'Geen resultaten gevonden.') return { empty: true };
    return { recipe: d, options: isInternet ? { mode: 'internet' } : {} };
  } catch (err) {
    console.error(err);
    return { error: true };
  }
}

// Het volgende recept halen we al op terwijl je naar het huidige kijkt, zodat
// het na het swipen meteen klaarstaat (foto inbegrepen). De sleutel bevat de
// filters: zet je die tussendoor anders, dan gooien we het klaarliggende
// recept weg in plaats van er een te tonen dat niet meer klopt.
let nextRandomRecipe = null;

function randomRecipeKey() {
  const isInternet = recipeSourceMode === 'internet';
  const qs = buildRecipeToolParams({ includeSearch: false, includeDatabase: !isInternet }).toString();
  return `${recipeSourceMode}|${getValidToken() ? 'in' : 'gast'}|${qs}`;
}

function prefetchNextRandomRecipe(currentUrl = '') {
  const key = randomRecipeKey();
  const promise = (async () => {
    let result = await fetchRandomRecipe();
    // Hetzelfde recept als nu in beeld voelt als een swipe die niets deed.
    if (result.recipe && currentUrl && result.recipe.url === currentUrl) {
      const nogEen = await fetchRandomRecipe();
      if (nogEen.recipe) result = nogEen;
    }
    const url = result.recipe?.url;
    if (url) {
      fetchRecipeImage(url).then(src => {
        if (!src) return;
        const img = new Image();
        img.referrerPolicy = 'no-referrer';
        img.src = src;
      });
    }
    return result;
  })();
  nextRandomRecipe = { key, promise };
}

function takeRandomRecipe() {
  const klaar = nextRandomRecipe && nextRandomRecipe.key === randomRecipeKey()
    ? nextRandomRecipe.promise
    : null;
  nextRandomRecipe = null;
  if (!klaar) return fetchRandomRecipe();
  // Mislukte de voorlader (bijv. even geen netwerk), probeer het dan nu nog.
  return klaar.then(result => (result.error ? fetchRandomRecipe() : result));
}

function presentRandomResult(result, { swap = false } = {}) {
  if (result.recipe) {
    showRandomResult(result.recipe, { ...result.options, swap });
  } else if (result.empty) {
    showRandomMessage('Geen resultaten gevonden.');
  } else {
    showRandomMessage('Er ging iets fout bij het ophalen van een random recept.');
  }
}

async function drawRandomRecipe() {
  presentRandomResult(await takeRandomRecipe());
}

document.getElementById('randomBtn').addEventListener('click', () => drawRandomRecipe());

// Het pijltje onderaan het eerste scherm (alleen op telefoon zichtbaar)
// schuift soepel door naar 'Hoe werkt het?'.
document.getElementById('homeScrollCue')?.addEventListener('click', () => {
  const doel = document.getElementById('hoeWerktHet');
  if (!doel) return;
  const topbar = document.querySelector('.topbar');
  const marge = (topbar ? topbar.getBoundingClientRect().bottom : 0) + 12;
  const top = doel.getBoundingClientRect().top + window.scrollY - marge;
  const minderBeweging = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  window.scrollTo({ top, behavior: minderBeweging ? 'auto' : 'smooth' });
});

/* — Help me kiezen —
   De vijf filters staan niet meer als rij keuzelijsten op het beginscherm,
   maar worden als vragen één voor één gesteld. De verborgen multi-selects
   blijven de bron: het venster leest ze bij openen en schrijft ze bij het
   afronden terug, zodat zoeken, random en de SEO-links gewoon blijven werken. */
const FINDER_STEPS = [
  { select: dishTypeSelect, param: 'dish_type', placeholder: 'Soort gerecht', kicker: 'Soort gerecht', question: 'Waar heb je zin in?', multiple: true },
  { select: mealCategorySelect, param: 'meal_category', placeholder: 'Menugang', kicker: 'Menugang', question: 'Wat voor gang wordt het?', multiple: false },
  { select: mealTypeSelect, param: 'meal_type', placeholder: 'Doel gerecht', kicker: 'Doel gerecht', question: 'Wat past bij vandaag?', multiple: false },
  { select: timeRequiredSelect, param: 'time_required', placeholder: 'Tijd', kicker: 'Tijd', question: 'Hoeveel tijd heb je?', multiple: true },
  { select: calorieRangeSelect, param: 'calorieRange', placeholder: 'Calorieën', kicker: 'Calorieën', question: 'Hoeveel calorieën mag het zijn?', multiple: false, suffix: ' kcal' }
];
const finderWizardModal = document.getElementById('finderWizardModal');
const finderWizardProgress = finderWizardModal?.querySelector('.finder-wizard-progress');
const finderWizardKicker = document.getElementById('finderWizardKicker');
const finderWizardQuestion = document.getElementById('finderWizardQuestion');
const finderWizardHint = document.getElementById('finderWizardHint');
const finderWizardOptions = document.getElementById('finderWizardOptions');
const finderWizardBack = document.getElementById('finderWizardBack');
const finderWizardNext = document.getElementById('finderWizardNext');
const finderWizardFinish = finderWizardModal?.querySelector('.finder-wizard-finish');
const finderActiveFilters = document.getElementById('finderActiveFilters');
let finderDraft = [];
let finderStepIndex = 0;

function getFinderStepOptions(step) {
  return Array.from(step.select?.options || [])
    .map(opt => (opt.value || opt.textContent || '').trim())
    .filter(text => text && text !== step.placeholder);
}

function finderValueLabel(step, value) {
  return `${value}${step.suffix || ''}`;
}

function renderFinderWizard() {
  if (!finderWizardModal) return;
  const isSummary = finderStepIndex >= FINDER_STEPS.length;

  renderFinderProgress(isSummary);
  finderWizardBack.classList.toggle('is-invisible', finderStepIndex === 0);
  finderWizardNext.classList.toggle('hidden', isSummary);
  finderWizardFinish.classList.toggle('hidden', !isSummary);

  if (isSummary) {
    finderWizardKicker.textContent = 'Klaar';
    finderWizardQuestion.textContent = 'Dit gaan we zoeken';
    finderWizardHint.textContent = 'Tik op een regel om hem aan te passen.';
    finderWizardOptions.className = 'finder-wizard-options finder-wizard-summary';
    finderWizardOptions.innerHTML = FINDER_STEPS.map((step, i) => {
      const values = finderDraft[i] || [];
      const text = values.length
        ? values.map(v => escapeHtml(finderValueLabel(step, v))).join(', ')
        : '<span class="finder-summary-any">Maakt niet uit</span>';
      return `
        <button type="button" class="finder-summary-row" data-finder-goto="${i}">
          <span class="finder-summary-label">${escapeHtml(step.kicker)}</span>
          <span class="finder-summary-value">${text}</span>
          <span class="finder-summary-chevron" aria-hidden="true"></span>
        </button>`;
    }).join('');
    return;
  }

  const step = FINDER_STEPS[finderStepIndex];
  const chosen = finderDraft[finderStepIndex] || [];
  finderWizardKicker.textContent = step.kicker;
  finderWizardQuestion.textContent = step.question;
  finderWizardOptions.className = 'finder-wizard-options';
  updateFinderNextLabel();

  // Alleen keuzes tonen die samen met de eerdere antwoorden nog recepten
  // opleveren. Nog niet binnen? Dan even lege plekjes en daarna opnieuw tekenen.
  const beschikbaar = readyFinderOptions(finderStepIndex);
  if (!beschikbaar) {
    finderWizardHint.textContent = 'Even kijken wat er kan…';
    finderWizardOptions.innerHTML = [72, 96, 64, 88, 110, 70]
      .map(breedte => `<span class="finder-option is-skeleton" style="width:${breedte}px" aria-hidden="true"></span>`)
      .join('');
    const wachtStap = finderStepIndex;
    prepareFinderStep(wachtStap).then(() => {
      if (finderStepIndex === wachtStap && !finderWizardModal.classList.contains('hidden')) renderFinderWizard();
    });
    return;
  }

  if (!beschikbaar.length) {
    finderWizardHint.textContent = 'Met je eerdere antwoorden valt hier niets te kiezen.';
    finderWizardOptions.innerHTML = '';
    return;
  }

  finderWizardHint.textContent = step.multiple ? 'Kies er één of meer, of sla over.' : 'Kies er één, of sla over.';
  finderWizardOptions.innerHTML = beschikbaar.map(value => `
    <button type="button" class="finder-option" data-finder-value="${escapeAttr(value)}" aria-pressed="${chosen.includes(value) ? 'true' : 'false'}">
      ${escapeHtml(finderValueLabel(step, value))}
    </button>`).join('');
}

// --- Alleen keuzes die nog iets opleveren ---------------------------------
// De server zegt per vraag welke opties, samen met de antwoorden op de
// vragen ervoor, nog minstens één recept geven (/api/recipe-finder-options).
// Per combinatie van eerdere antwoorden één keer vragen; het antwoord (of de
// vraag die nog loopt) bewaren we in deze cache.
const finderOptionsCache = new Map();

function finderOptionsKey(stepIndex) {
  const eerder = FINDER_STEPS.slice(0, stepIndex)
    .map((s, i) => `${s.param}=${[...(finderDraft[i] || [])].sort().join('|')}`)
    .join('&');
  const kookboek = recipeSourceMode === 'internet' ? '' : String(getActiveDatabaseOwnerId() || '');
  return `${recipeSourceMode}|${kookboek}|${getValidToken() ? 'in' : 'gast'}|${FINDER_STEPS[stepIndex].param}|${eerder}`;
}

function readyFinderOptions(stepIndex) {
  const waarde = finderOptionsCache.get(finderOptionsKey(stepIndex));
  return Array.isArray(waarde) ? waarde : null;
}

async function ensureFinderOptions(stepIndex) {
  const key = finderOptionsKey(stepIndex);
  const bekend = finderOptionsCache.get(key);
  if (bekend) return bekend;

  const step = FINDER_STEPS[stepIndex];
  const alles = getFinderStepOptions(step);
  const params = new URLSearchParams({ field: step.param });
  if (recipeSourceMode === 'internet') params.set('source', 'internet');
  else appendActiveDatabaseParam(params);
  FINDER_STEPS.slice(0, stepIndex).forEach((s, i) => {
    (finderDraft[i] || []).forEach(value => params.append(s.param, value));
  });
  alles.forEach(option => params.append('option', option));

  const vraag = fetch(`${API_BASE}/api/recipe-finder-options?${params.toString()}`, { headers: authHeaders() })
    .then(res => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
    .then(data => (Array.isArray(data?.options) ? data.options : alles))
    // Lukt het niet, dan liever alle keuzes laten zien dan geen enkele.
    .catch(() => alles);
  finderOptionsCache.set(key, vraag);
  const resultaat = await vraag;
  if (finderOptionsCache.get(key) === vraag) finderOptionsCache.set(key, resultaat);
  return resultaat;
}

// Loopt de vragen tot en met 'doel' langs en haalt bij elke vraag de keuzes
// weg die door een eerder antwoord niet meer kunnen. Zo kan een oude keuze
// (bijv. nadat je vraag 1 hebt aangepast) nooit een lege zoekopdracht geven.
async function prepareFinderStep(doel) {
  const laatste = Math.min(doel, FINDER_STEPS.length - 1);
  for (let i = 0; i <= laatste; i++) {
    const beschikbaar = await ensureFinderOptions(i);
    finderDraft[i] = (finderDraft[i] || []).filter(value => beschikbaar.includes(value));
  }
}

// Genummerde bolletjes zoals bij 'Voeg een recept toe', met een lijntje
// ertussen dat vol loopt naarmate je verder bent. Eén keer opbouwen en daarna
// alleen de klassen wisselen: dan lopen de kleur en het lijntje vloeiend over
// in plaats van in één klap te verspringen. Tik op een bolletje om naar die
// vraag te springen.
function renderFinderProgress(isSummary) {
  if (!finderWizardProgress.children.length) {
    finderWizardProgress.innerHTML = FINDER_STEPS.map((step, i) => {
      const dot = `<button type="button" class="finder-wizard-dot" data-finder-goto="${i}"
        aria-label="Vraag ${i + 1}: ${escapeAttr(step.kicker)}">${i + 1}</button>`;
      const line = i < FINDER_STEPS.length - 1
        ? '<span class="finder-wizard-line" aria-hidden="true"></span>'
        : '';
      return dot + line;
    }).join('');
  }
  finderWizardProgress.querySelectorAll('.finder-wizard-dot').forEach((dot, i) => {
    const isCurrent = !isSummary && i === finderStepIndex;
    dot.classList.toggle('is-done', isSummary || i < finderStepIndex);
    dot.classList.toggle('is-current', isCurrent);
    if (isCurrent) dot.setAttribute('aria-current', 'step');
    else dot.removeAttribute('aria-current');
  });
  finderWizardProgress.querySelectorAll('.finder-wizard-line').forEach((line, i) => {
    line.classList.toggle('is-done', isSummary || i < finderStepIndex);
  });
}

function updateFinderNextLabel() {
  const chosen = finderDraft[finderStepIndex] || [];
  finderWizardNext.textContent = chosen.length ? 'Volgende' : 'Maakt niet uit';
}

function openFinderWizard(startStep = 0) {
  if (!finderWizardModal) return;
  clearTimeout(finderStepTimer);
  if (finderWizardBody) {
    finderWizardBody.classList.remove('is-leaving', 'is-entering', 'is-resizing');
    finderWizardBody.style.height = '';
  }
  // Je kookboek kan sinds de vorige keer veranderd zijn: opnieuw vragen.
  finderOptionsCache.clear();
  finderNavToken++;
  finderDraft = FINDER_STEPS.map(step => getSelectedValues(step.select));
  finderStepIndex = startStep;
  renderFinderWizard();
  finderWizardModal.classList.remove('hidden');
  finderWizardModal.setAttribute('aria-hidden', 'false');
}

function closeFinderWizard() {
  if (!finderWizardModal) return;
  hideModal(finderWizardModal);
  finderWizardModal.setAttribute('aria-hidden', 'true');
}

function applyFinderDraft() {
  FINDER_STEPS.forEach((step, i) => {
    step.select?._multiSelectApi?.setValues(finderDraft[i] || []);
  });
}

// Van vraag naar vraag: de oude vraag schuift weg en vervaagt, de nieuwe komt
// van de andere kant binnen (terug gaat andersom), en het venster groeit of
// krimpt soepel mee naar de nieuwe hoogte in plaats van te verspringen.
const finderWizardBody = finderWizardModal?.querySelector('.finder-wizard-body');
const FINDER_LEAVE_MS = 140;
const FINDER_RESIZE_MS = 300;
let finderStepTimer = null;
let finderNavToken = 0;

async function goToFinderStep(index) {
  const next = Math.max(0, Math.min(index, FINDER_STEPS.length));
  if (next === finderStepIndex) return;
  // Eerst weten welke keuzes er bij de volgende vraag nog zijn (meestal al
  // binnen), dan pas de overgang; anders schuift er een lege vraag binnen.
  const token = ++finderNavToken;
  await prepareFinderStep(next);
  if (token !== finderNavToken || finderWizardModal.classList.contains('hidden')) return;
  const richting = next > finderStepIndex ? 1 : -1;
  const body = finderWizardBody;
  const minderBeweging = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  const toon = () => {
    finderStepIndex = next;
    renderFinderWizard();
    finderWizardModal.querySelector('.modal-content')?.scrollTo({ top: 0 });
  };

  if (!body || minderBeweging) {
    toon();
    return;
  }

  clearTimeout(finderStepTimer);
  const beginHoogte = body.offsetHeight;
  body.style.setProperty('--finder-dir', richting);
  body.classList.remove('is-entering');
  body.classList.add('is-leaving');

  finderStepTimer = setTimeout(() => {
    toon();
    // Nieuwe inhoud staat klaar aan de andere kant, nog onzichtbaar, op de
    // oude hoogte. Daarna in één frame naar de eindstand laten lopen.
    body.classList.remove('is-leaving');
    body.classList.add('is-entering', 'is-resizing');
    // Eerst de natuurlijke hoogte van de nieuwe vraag meten (scrollHeight
    // werkt alleen bij groeien, niet bij krimpen), dan terug naar de oude.
    body.style.height = 'auto';
    const eindHoogte = body.offsetHeight;
    body.style.height = `${beginHoogte}px`;
    void body.offsetHeight;
    body.classList.remove('is-entering');
    body.style.height = `${eindHoogte}px`;
    finderStepTimer = setTimeout(() => {
      body.style.height = '';
      body.classList.remove('is-resizing');
    }, FINDER_RESIZE_MS);
  }, FINDER_LEAVE_MS);
}

finderWizardOptions?.addEventListener('click', e => {
  const goto = e.target.closest('[data-finder-goto]');
  if (goto) {
    goToFinderStep(Number(goto.dataset.finderGoto));
    return;
  }
  const optionBtn = e.target.closest('.finder-option');
  if (!optionBtn) return;
  const step = FINDER_STEPS[finderStepIndex];
  const value = optionBtn.dataset.finderValue;
  const chosen = finderDraft[finderStepIndex] || [];
  if (step.multiple) {
    finderDraft[finderStepIndex] = chosen.includes(value)
      ? chosen.filter(v => v !== value)
      : [...chosen, value];
  } else {
    finderDraft[finderStepIndex] = chosen.includes(value) ? [] : [value];
  }
  finderWizardOptions.querySelectorAll('.finder-option').forEach(btn => {
    btn.setAttribute('aria-pressed', finderDraft[finderStepIndex].includes(btn.dataset.finderValue) ? 'true' : 'false');
  });
  updateFinderNextLabel();
  // Alvast vragen wat er bij de volgende vraag kan, zodat 'Volgende' meteen
  // doorloopt.
  if (finderStepIndex + 1 < FINDER_STEPS.length) ensureFinderOptions(finderStepIndex + 1);
});

finderWizardNext?.addEventListener('click', () => goToFinderStep(finderStepIndex + 1));
finderWizardProgress?.addEventListener('click', e => {
  const dot = e.target.closest('[data-finder-goto]');
  if (dot) goToFinderStep(Number(dot.dataset.finderGoto));
});
finderWizardBack?.addEventListener('click', () => goToFinderStep(finderStepIndex - 1));

document.getElementById('finderWizardShow')?.addEventListener('click', () => {
  applyFinderDraft();
  closeFinderWizard();
  document.getElementById('searchBtn')?.click();
  setTimeout(() => resultDiv?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 250);
});

document.getElementById('finderWizardRandom')?.addEventListener('click', () => {
  applyFinderDraft();
  closeFinderWizard();
  drawRandomRecipe();
});

document.getElementById('openFinderWizardBtn')?.addEventListener('click', () => openFinderWizard(0));
document.getElementById('closeFinderWizardModal')?.addEventListener('click', closeFinderWizard);
finderWizardModal?.addEventListener('click', e => {
  if (e.target === finderWizardModal) closeFinderWizard();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && finderWizardModal && !finderWizardModal.classList.contains('hidden')) {
    closeFinderWizard();
  }
});

// De gekozen wensen als labeltjes onder de twee knoppen. Zonder dit zou je
// niet meer zien dat zoeken en random gefilterd zijn, want de keuzelijsten
// zelf staan niet meer in beeld.
function renderFinderActiveFilters() {
  if (!finderActiveFilters) return;
  const chips = [];
  FINDER_STEPS.forEach((step, i) => {
    getSelectedValues(step.select).forEach(value => {
      chips.push(`
        <button type="button" class="finder-active-chip" data-finder-step="${i}" data-finder-value="${escapeAttr(value)}" aria-label="${escapeAttr(`${finderValueLabel(step, value)} weghalen`)}">
          ${escapeHtml(finderValueLabel(step, value))}
          <span class="finder-active-chip-x" aria-hidden="true"></span>
        </button>`);
    });
  });
  const randomSub = document.querySelector('#randomBtn .finder-choice-sub');
  if (randomSub) randomSub.textContent = chips.length ? 'Binnen je wensen' : 'Willekeurig recept';
  finderActiveFilters.classList.toggle('hidden', chips.length === 0);
  if (!chips.length) {
    finderActiveFilters.innerHTML = '';
    return;
  }
  finderActiveFilters.innerHTML = `
    <span class="finder-active-label">Je wensen</span>
    ${chips.join('')}
    <button type="button" class="finder-active-clear">Wis alles</button>`;
}

finderActiveFilters?.addEventListener('click', e => {
  if (e.target.closest('.finder-active-clear')) {
    FINDER_STEPS.forEach(step => step.select?._multiSelectApi?.clear());
    return;
  }
  const chip = e.target.closest('.finder-active-chip');
  if (!chip) return;
  const step = FINDER_STEPS[Number(chip.dataset.finderStep)];
  if (!step?.select?._multiSelectApi) return;
  step.select._multiSelectApi.setValues(
    getSelectedValues(step.select).filter(v => v !== chip.dataset.finderValue)
  );
});

FINDER_STEPS.forEach(step => step.select?.addEventListener('change', renderFinderActiveFilters));
renderFinderActiveFilters();

/* — Filters uit de URL overnemen —
   De SEO-pagina's (/wat-eten-we-vandaag, /recepten/...) linken hierheen met de
   filters die bij die pagina horen in de query, bijvoorbeeld
   /?time_required=Onder+de+30+minuten#kiesRecept. Dan staat de kiezer meteen
   goed en zoekt hij ook meteen, zodat de bezoeker niet op een leeg scherm
   belandt. Een aangeklikt recept uit de lijst op zo'n pagina komt binnen met
   source=internet en recipe=<url>: dan zoekt de kiezer "Van het internet" en
   staat dat recept bovenaan. Draait ná het aanmaken van de multi-selects en
   de zoekknop, want het gebruikt allebei. */
(function applyFiltersFromUrl() {
  const FILTER_PARAMS = [
    ['dish_type', 'dishType'],
    ['meal_category', 'mealCategory'],
    ['meal_type', 'mealType'],
    ['time_required', 'timeRequired'],
    ['calorieRange', 'calorieRange']
  ];

  let params;
  try {
    params = new URLSearchParams(window.location.search);
  } catch (_err) {
    return;
  }

  let applied = false;
  FILTER_PARAMS.forEach(([param, selectId]) => {
    const values = params.getAll(param).filter(Boolean);
    if (!values.length) return;
    setMultiSelectValues(selectId, values);
    applied = true;
  });

  const searchTerm = (params.get('search') || '').trim();
  if (searchTerm) {
    const searchInput = document.getElementById('searchTerm');
    if (searchInput) searchInput.value = searchTerm;
    applied = true;
  }

  if (params.get('source') === 'internet') {
    setRecipeSourceMode('internet');
    pinnedInternetRecipeUrl = (params.get('recipe') || '').trim() || null;
    applied = true;
  }

  if (!applied) return;

  // De filters staan nu in de UI; de query mag uit de adresbalk zodat een
  // gedeelde of ververste URL niet steeds opnieuw gaat zoeken.
  window.history.replaceState(
    {},
    document.title,
    window.location.pathname + window.location.hash
  );

  activateTab('#kiesRecept');
  document.getElementById('searchBtn')?.click();
})();

// Lege database: meteen de drie manieren om te beginnen laten zien, in plaats
// van één knop naar een formulier waar je dan alsnog moet kiezen.
function emptyDatabaseHtml() {
  return `
    <div class="empty-state">
      <p class="empty-state-title">Je kookboek is nog leeg</p>
      <div class="empty-state-actions">
        <button type="button" class="green-btn" data-empty-action="links">Links plakken</button>
        <button type="button" class="ghost-btn" data-empty-action="packs">Recept pakketten</button>
        <button type="button" class="ghost-btn" data-empty-action="own">Eigen recept</button>
      </div>
    </div>`;
}

document.addEventListener('click', e => {
  const btn = e.target.closest('[data-empty-action]');
  if (!btn) return;
  const action = btn.dataset.emptyAction;
  if (action === 'packs') {
    openRecipePackFlow({ fromOnboarding: false });
    return;
  }
  activateTab('#voegReceptToe');
  if (action === 'own') {
    setAddRecipeMode('own');
  } else {
    setLinkBulkMode(true);
    // Staat er nog een afgeronde ronde, dan eerst terug naar het plakveld.
    if (bulkDoneStep && !bulkDoneStep.hidden) resetBulk();
    document.getElementById('bulkUrls')?.focus();
  }
});

function showRecipes(arr, options = {}) {
  if (!arr || arr.length === 0) {
    const isInternetMode = options.mode === 'internet';
    if (!isInternetMode && getValidToken()) {
      resultDiv.innerHTML = emptyDatabaseHtml();
    } else {
      resultDiv.innerHTML = '<p>Geen resultaten gevonden.</p>';
    }
    return;
  }
  searchResults = { recipes: arr, options };
  renderSearchResultsPage();
}

// Zoekresultaten van 'Kies een recept' als horizontale carrousel: op
// telefoon één kaart met een stukje van de volgende ernaast, op een breder
// scherm twee of drie naast elkaar. Swipen (of de pijltjes) brengt je door de
// lijst; dat scrollen en vastklikken op een kaart doet de browser zelf via
// scroll-snap in de CSS. Eén resultaat blijft de brede losse kaart.
let searchResults = { recipes: [], options: {} };
let searchCarouselCleanup = () => {};

function renderSearchResultsPage() {
  const { recipes, options } = searchResults;
  searchCarouselCleanup();

  // Zelfde compacte kaart als in de random-popup en het overzicht. Guests in
  // de kookboek-modus krijgen de voorbeeld-banner erboven, zoals voorheen.
  const guestBanner = (options.mode !== 'internet' && isGuestUser()) ? guestDemoBannerHtml() : '';
  resultDiv.innerHTML = `${guestBanner}${buildRecipeCarouselHtml(recipes, options, 'Zoekresultaten')}`;

  if (recipes.length <= 1) {
    hydrateResultImages();
    refreshRecipeNoteButtons();
    return;
  }
  searchCarouselCleanup = initRecipeCarousel(resultDiv);
}

// De swipe-rij met compacte kaarten: de zoekresultaten en het raster van
// 'Overzicht recepten'. Eén recept staat als losse kaart gecentreerd.
function buildRecipeCarouselHtml(recipes, options, label) {
  const kaartenHtml = recipes.map(r => buildCompactRecipeCardHtml(r, options)).join('');
  if (recipes.length <= 1) {
    return `<div class="recipe-cards-container search-results recipe-grid-cards compact-grid compact-single">${kaartenHtml}</div>`;
  }

  return `
    <section class="search-carousel" aria-label="${escapeAttr(label)}">
      <div class="search-carousel-head">
        <p class="search-carousel-count" aria-live="polite"></p>
        <div class="search-carousel-arrows">
          <button type="button" class="search-carousel-arrow" data-carousel-dir="-1" aria-label="Vorige recepten">
            <span class="search-carousel-chevron is-prev" aria-hidden="true"></span>
          </button>
          <button type="button" class="search-carousel-arrow" data-carousel-dir="1" aria-label="Volgende recepten">
            <span class="search-carousel-chevron" aria-hidden="true"></span>
          </button>
        </div>
      </div>
      <div class="recipe-cards-container search-results recipe-grid-cards compact-grid search-carousel-track">${kaartenHtml}</div>
      <p class="search-carousel-hint">
        <span class="search-carousel-hint-chevron is-prev" aria-hidden="true"></span>
        <span class="search-carousel-hint-touch">Swipe voor meer recepten</span>
        <span class="search-carousel-hint-mouse">Sleep opzij of gebruik de pijltjes</span>
        <span class="search-carousel-hint-chevron" aria-hidden="true"></span>
      </p>
    </section>`;
}

// Zet de rij uit buildRecipeCarouselHtml in `container` aan. Geeft een functie
// terug die de luisteraars weer opruimt voordat de rij opnieuw wordt gebouwd.
function initRecipeCarousel(container) {
  const track = container.querySelector('.search-carousel-track');
  if (!track) return () => {};
  track.setAttribute('tabindex', '0');
  track.querySelectorAll('.result-image-cell').forEach(cell => cell.classList.add('is-lazy'));
  const observer = observeSearchCarouselImages(track);
  const stopRij = bindSearchCarousel(track);
  return () => {
    observer?.disconnect();
    stopRij();
  };
}

// Alleen de foto's van kaarten die (bijna) in beeld zijn ophalen. Bij veel
// resultaten scheelt dat tientallen verzoeken die je misschien nooit ziet.
function observeSearchCarouselImages(track) {
  const laad = cell => {
    if (!cell.classList.contains('is-lazy')) return;
    cell.classList.remove('is-lazy');
    const url = decodeURIComponent(cell.dataset.url || '');
    fetchRecipeImage(url).then(imageUrl => setResultCardImage(cell, imageUrl, cell.dataset.title || 'Recept'));
  };
  if (!('IntersectionObserver' in window)) {
    track.querySelectorAll('.result-image-cell.is-lazy').forEach(laad);
    return null;
  }
  const observer = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      laad(entry.target);
      observer.unobserve(entry.target);
    });
  }, { root: track, rootMargin: '0px 100% 0px 100%' });
  track.querySelectorAll('.result-image-cell.is-lazy').forEach(cell => observer.observe(cell));
  return observer;
}

function bindSearchCarousel(track) {
  const carousel = track.closest('.search-carousel');
  const teller = carousel.querySelector('.search-carousel-count');
  const [vorige, volgende] = carousel.querySelectorAll('.search-carousel-arrow');
  const kaarten = Array.from(track.querySelectorAll('.recipe-card'));
  const totaal = kaarten.length;

  const stap = () => {
    if (kaarten.length < 2) return track.clientWidth || 1;
    return kaarten[1].offsetLeft - kaarten[0].offsetLeft || 1;
  };
  // Hoeveel kaarten er volledig in beeld staan. De rij loopt door tot in de
  // witruimte van het kader en de volgende kaart steekt een stukje uit; die
  // tellen dus niet mee.
  const zichtbaar = () => {
    const stijl = getComputedStyle(track);
    const binnen = track.clientWidth - parseFloat(stijl.paddingLeft) - parseFloat(stijl.paddingRight);
    const gat = parseFloat(stijl.columnGap) || 0;
    return Math.max(1, Math.floor((binnen + gat) / stap()));
  };

  const werkBij = () => {
    const perScherm = zichtbaar();
    const maxScroll = track.scrollWidth - track.clientWidth;
    const aanEind = track.scrollLeft >= maxScroll - 4;
    let eerste = Math.round(track.scrollLeft / stap()) + 1;
    if (aanEind) eerste = Math.max(1, totaal - perScherm + 1);
    eerste = Math.min(Math.max(eerste, 1), totaal);
    const laatste = Math.min(totaal, eerste + perScherm - 1);
    teller.textContent = perScherm > 1
      ? `${eerste}–${laatste} van ${totaal} recepten`
      : `${eerste} van ${totaal} recepten`;
    vorige.disabled = track.scrollLeft <= 4;
    volgende.disabled = aanEind;
  };

  let gepland = false;
  track.addEventListener('scroll', () => {
    if (gepland) return;
    gepland = true;
    requestAnimationFrame(() => {
      gepland = false;
      werkBij();
    });
  }, { passive: true });

  [vorige, volgende].forEach(knop => knop.addEventListener('click', () => {
    closeAllRecipeExportMenus();
    track.scrollBy({ left: Number(knop.dataset.carouselDir) * stap() * zichtbaar(), behavior: 'smooth' });
  }));

  // Met het toetsenbord door de kaarten, zoals met de pijltjes.
  track.addEventListener('keydown', e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (e.target !== track) return;
    e.preventDefault();
    track.scrollBy({ left: (e.key === 'ArrowLeft' ? -1 : 1) * stap(), behavior: 'smooth' });
  });

  bindSearchCarouselDrag(track, stap);
  nudgeSearchCarouselOnce(track);

  werkBij();
  // Opnieuw tellen als de rij van maat verandert: bij draaien of een smaller
  // venster, maar ook als een verborgen tabblad (het overzicht wordt al bij het
  // laden gebouwd) of de raster-weergave zichtbaar wordt.
  if (!('ResizeObserver' in window)) {
    window.addEventListener('resize', werkBij, { passive: true });
    return () => window.removeEventListener('resize', werkBij);
  }
  const maat = new ResizeObserver(werkBij);
  maat.observe(track);
  return () => maat.disconnect();
}

// Met de muis kun je de rij ook slepen, zoals met een vinger. Tijdens het
// slepen staat het vastklikken (scroll-snap) uit; bij loslaten schuift de rij
// naar de dichtstbijzijnde kaart, met de vaart van je beweging erbij. Een klik
// die eigenlijk het einde van een sleepbeweging was, opent geen recept.
function bindSearchCarouselDrag(track, stap) {
  let sleep = null;
  let negeerKlik = false;

  track.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    if (e.target.closest('input, select, textarea, .recipe-export-dropdown')) return;
    sleep = { id: e.pointerId, x: e.clientX, begin: track.scrollLeft, bewogen: false, punten: [{ x: e.clientX, t: e.timeStamp }] };
  });

  track.addEventListener('pointermove', e => {
    if (!sleep || e.pointerId !== sleep.id) return;
    const dx = e.clientX - sleep.x;
    if (!sleep.bewogen) {
      if (Math.abs(dx) < 6) return;
      sleep.bewogen = true;
      track.classList.add('is-dragging');
      try {
        track.setPointerCapture(e.pointerId);
      } catch {
        // Pointer al weg; slepen werkt ook zonder capture.
      }
      closeAllRecipeExportMenus();
    }
    track.scrollLeft = sleep.begin - dx;
    sleep.punten.push({ x: e.clientX, t: e.timeStamp });
    if (sleep.punten.length > 6) sleep.punten.shift();
  });

  const stop = e => {
    if (!sleep || e.pointerId !== sleep.id) return;
    const klaar = sleep;
    sleep = null;
    if (!klaar.bewogen) return;
    negeerKlik = true;
    setTimeout(() => { negeerKlik = false; }, 80);

    // Een snelle veeg gaat naar de volgende kaart in die richting, een
    // langzame sleep klikt vast op de dichtstbijzijnde. Nooit verder dan één
    // kaart voorbij waar je losliet, hoe hard je ook veegt.
    const eerste = klaar.punten[0];
    const laatste = klaar.punten[klaar.punten.length - 1];
    const dt = Math.max(16, laatste.t - eerste.t);
    const snelheid = (laatste.x - eerste.x) / dt; // px per ms
    const positie = track.scrollLeft / stap();
    let index = Math.round(positie);
    if (snelheid < -0.3) index = Math.ceil(positie);
    else if (snelheid > 0.3) index = Math.floor(positie);
    index = Math.max(0, index);
    track.classList.remove('is-dragging');
    track.scrollTo({ left: index * stap(), behavior: 'smooth' });
  };
  track.addEventListener('pointerup', stop);
  track.addEventListener('pointercancel', stop);

  track.addEventListener('click', e => {
    if (!negeerKlik) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  // Anders sleept de browser de foto of link mee in plaats van de rij.
  track.addEventListener('dragstart', e => e.preventDefault());
}

// De eerste keer dat je zoekresultaten ziet, schuift de rij even kort opzij
// en terug: zo zie je dat je erdoorheen kunt swipen. Daarna niet meer.
const SEARCH_CAROUSEL_SEEN_KEY = 'kookkeuze-search-carousel-seen';

function nudgeSearchCarouselOnce(track) {
  let gezien = false;
  try {
    gezien = localStorage.getItem(SEARCH_CAROUSEL_SEEN_KEY) === '1';
  } catch {
    gezien = true;
  }
  const markeer = () => {
    try {
      localStorage.setItem(SEARCH_CAROUSEL_SEEN_KEY, '1');
    } catch {
      // Geen opslag (privévenster): dan wiebelt hij de volgende keer weer.
    }
  };
  // Zelf gescrold of gesleept? Dan weet je het al.
  track.addEventListener('scroll', markeer, { once: true, passive: true });
  if (gezien) return;
  setTimeout(() => {
    if (track.scrollLeft > 0 || !track.isConnected) return;
    track.classList.add('is-nudging');
    // Alleen het einde van het wiebelen telt, niet dat van een foto die
    // binnen een kaart invaagt (die animationend borrelt ook op).
    const klaar = e => {
      if (!e.target.classList?.contains('recipe-card')) return;
      track.classList.remove('is-nudging');
      track.removeEventListener('animationend', klaar);
    };
    track.addEventListener('animationend', klaar);
  }, 700);
}

function buildRecipeCardsHtml(arr, options = {}) {
  const isInternetMode = options.mode === 'internet';
  // Meerdere resultaten staan op een breed scherm naast elkaar in een raster
  // (2 of 3 per rij), net als het receptoverzicht. Bij één resultaat — Random
  // of het weekmenu-voorbeeld — blijft de brede kaart met de grote foto staan.
  const containerClasses = ['recipe-cards-container', 'search-results'];
  // Een doorgebladerde zoeklijst houdt ook op een laatste pagina met één
  // recept het raster (forceGrid), anders springt die ene kaart naar breed.
  containerClasses.push(arr.length === 1 && !options.forceGrid ? 'single-result' : 'recipe-grid-cards');
  if (options.extraClass) containerClasses.push(options.extraClass);
  // Het overzicht vraagt datzelfde raster expliciet aan; die staat er dan al in.
  const containerClass = [...new Set(containerClasses)].join(' ');
  const sharedTargets = getSharedDatabaseTargets();
  const importMode = isSharedDatabaseActive()
    ? 'to-own'
    : (sharedTargets.length ? 'to-shared' : null);
  const importLabel = importMode === 'to-own'
    ? 'Importeer naar mijn kookboek'
    : 'Importeer naar gedeeld kookboek';
  // Voor guests in de database-modus: subtiele voorbeeld-banner boven de resultaten.
  const guestBanner = (!isInternetMode && !options.hideGuestBanner && isGuestUser())
    ? guestDemoBannerHtml()
    : '';
  let html = `${guestBanner}<div class="${containerClass}">`;
  arr.forEach(r => {
    const recipeId = Number(r.id) > 0 ? Number(r.id) : '';
    const safeUrl = encodeURIComponent(r.url || '');
    const safeHref = safeRecipeHref(r.url);
    const safeTitle = escapeAttr(r.title || 'Recept');
    const displayTitle = escapeHtml(r.title || 'Recept');
    const safeDishType = escapeAttr(r.dish_type || '');
    const safeMealCategory = escapeAttr(r.meal_category || '');
    const safeMealType = escapeAttr(r.meal_type || '');
    const safeTimeRequired = escapeAttr(r.time_required || '');
    const safeCalories = r.calories == null ? '' : escapeAttr(String(r.calories));
    // Eigen recepten openen op Kookkeuze zelf, andere in een nieuw tabblad.
    const isOwn = isOwnRecipeUrl(r.url);
    html += `
      <div class="recipe-card">
        <div class="result-image-cell" data-url="${safeUrl}" data-title="${safeTitle}">
          <div class="recipe-card-image-skeleton"></div>
        </div>
        <div class="recipe-card-content">
          <div class="recipe-card-head">
            <h3>${displayTitle}</h3>
          </div>
          <div class="recipe-card-actions">
            <p class="recipe-link">${isOwn
              ? `<a href="${safeHref}" class="ext-link own-recipe-link">Bekijk&nbsp;recept</a>`
              : `<a href="${safeHref}" target="_blank" rel="noopener noreferrer" class="ext-link">
              Bekijk&nbsp;recept&nbsp;<img src="icons/externe-link.svg" alt="" class="recipe-link-ext-icon" /></a>`}</p>
            <div class="recipe-secondary-actions">
              ${renderRecipeNoteButton(recipeId, r.url || '', r.title || 'Recept', 'recipe-note-trigger--card')}
              <div class="recipe-export-menu">
                <button
                  type="button"
                  class="recipe-export-trigger"
                  data-export-toggle
                  aria-haspopup="true"
                  aria-expanded="false"
                  aria-label="Open exportmenu voor ${safeTitle}"
                >
                  <img src="icons/toevoegen-aan.svg" alt="" class="recipe-trigger-icon-img" />
                  <span>Toevoegen aan...</span>
                  <i class="fas fa-chevron-down export-chevron" aria-hidden="true"></i>
                </button>
                <div class="recipe-export-dropdown hidden" data-export-menu>
                  ${isInternetMode ? `
                    <button
                      type="button"
                      class="recipe-export-option plan-internet-recipe-btn"
                      data-recipe-title="${safeTitle}"
                      data-recipe-url="${safeUrl}"
                      data-recipe-dish-type="${safeDishType}"
                      data-recipe-meal-category="${safeMealCategory}"
                      data-recipe-meal-type="${safeMealType}"
                      data-recipe-time-required="${safeTimeRequired}"
                      data-recipe-calories="${safeCalories}"
                    >
                      <span class="export-option-icon" aria-hidden="true"><img src="icons/plan-weekmenu.svg" alt="" class="export-option-icon-img" /></span>
                      <span>Plan in weekmenu</span>
                    </button>
                    <button
                      type="button"
                      class="recipe-export-option save-internet-recipe-btn"
                      data-recipe-title="${safeTitle}"
                      data-recipe-url="${safeUrl}"
                      data-recipe-dish-type="${safeDishType}"
                      data-recipe-meal-category="${safeMealCategory}"
                      data-recipe-meal-type="${safeMealType}"
                      data-recipe-time-required="${safeTimeRequired}"
                      data-recipe-calories="${safeCalories}"
                    >
                      <span class="export-option-icon" aria-hidden="true"><img src="icons/toevoegen-kookboek.svg" alt="" class="export-option-icon-img" /></span>
                      <span>Voeg toe aan kookboek</span>
                    </button>
                  ` : `
                    <button type="button" class="recipe-export-option plan-recipe-btn" data-recipe-id="${r.id}" data-recipe-title="${safeTitle}">
                      <span class="export-option-icon" aria-hidden="true"><img src="icons/plan-weekmenu.svg" alt="" class="export-option-icon-img" /></span>
                      <span>Plan in weekmenu</span>
                    </button>
                    ${importMode ? `<button type="button" class="recipe-export-option import-recipe-btn" data-recipe-id="${r.id}" data-import-mode="${importMode}">
                      <span class="export-option-icon" aria-hidden="true"><img src="icons/toevoegen-kookboek.svg" alt="" class="export-option-icon-img" /></span>
                      <span>${importLabel}</span>
                    </button>` : ''}
                  `}
                </div>
              </div>
            </div>
          </div>
          <div class="recipe-meta-row">
            <span class="recipe-meta-pill"><strong>Tijd:</strong> ${escapeHtml(r.time_required || '-')}</span>
            <span class="recipe-meta-pill"><strong>Calorieën:</strong> ${r.calories == null || r.calories === '' ? '-' : `${escapeHtml(r.calories)} kcal`}</span>
          </div>
          <ul>
            <li><strong>Soort:</strong> ${escapeHtml(r.dish_type || '-')}</li>
            <li><strong>Menugang:</strong> ${escapeHtml(r.meal_category || '-')}</li>
            <li><strong>Doel gerecht:</strong> ${escapeHtml(r.meal_type || '-')}</li>
          </ul>
          <div class="recipe-shopping">
            <p class="recipe-shopping-label">Ingrediënten naar</p>
            <div class="recipe-shopping-actions">
              <button
                type="button"
                class="recipe-shopping-btn shopping-list-option"
                data-recipe-url="${safeUrl}"
                data-recipe-title="${safeTitle}"
                title="Zet de ingrediënten op je boodschappenlijst"
                aria-label="Ingrediënten van ${safeTitle} op je boodschappenlijst zetten"
              >
                <img src="icons/boodschappenlijst-tegel.svg" alt="" class="recipe-shopping-icon" />
                <span class="recipe-shopping-name">Boodschappenlijst</span>
              </button>
              <button
                type="button"
                class="recipe-shopping-btn notes-export-option"
                data-recipe-url="${safeUrl}"
                data-recipe-title="${safeTitle}"
                title="Deel de ingrediënten als notitie"
                aria-label="Boodschappenlijst van ${safeTitle} delen als notitie"
              >
                <img src="icons/notities.svg" alt="" class="recipe-shopping-icon" />
                <span class="recipe-shopping-name">Notities</span>
              </button>
            </div>
          </div>
        </div>
      </div>`;
  });
  html += '</div>';
  return html;
}

/* — Random recept in een gecentreerde popup — */
const randomRecipeModal = document.getElementById('randomRecipeModal');
const randomRecipeBody = document.getElementById('randomRecipeBody');
const closeRandomRecipeModalBtn = document.getElementById('closeRandomRecipeModal');

function openRandomRecipeModal() {
  if (!randomRecipeModal) return;
  randomRecipeModal.classList.remove('hidden');
  randomRecipeModal.setAttribute('aria-hidden', 'false');
}

function closeRandomRecipeModalPanel() {
  if (!randomRecipeModal) return;
  hideModal(randomRecipeModal);
  randomRecipeModal.classList.remove('from-add');
  randomRecipeModal.setAttribute('aria-hidden', 'true');
  closeAllRecipeExportMenus();
}

// De compacte receptkaart: in de random-popup en in het raster van 'Overzicht
// recepten'. Op telefoon moet hij in één scherm passen, dus compacter dan de
// kaart in de zoekresultaten: een plattere foto, de gegevens als labeltjes en
// de acties als tegels. De tegels gebruiken dezelfde klassen en
// data-attributen als de gewone kaart, zodat onRecipeCardClick ze zonder
// aanpassing afhandelt.
function buildCompactRecipeCardHtml(r, options = {}) {
  const isInternetMode = options.mode === 'internet';
  const sharedTargets = getSharedDatabaseTargets();
  const importMode = !isInternetMode && (isSharedDatabaseActive()
    ? 'to-own'
    : (sharedTargets.length ? 'to-shared' : null));

  const recipeId = Number(r.id) > 0 ? Number(r.id) : '';
  const safeUrl = encodeURIComponent(r.url || '');
  const safeHref = safeRecipeHref(r.url);
  const safeTitle = escapeAttr(r.title || 'Recept');
  const isOwn = isOwnRecipeUrl(r.url);
  const internetData = `
    data-recipe-title="${safeTitle}"
    data-recipe-url="${safeUrl}"
    data-recipe-dish-type="${escapeAttr(r.dish_type || '')}"
    data-recipe-meal-category="${escapeAttr(r.meal_category || '')}"
    data-recipe-meal-type="${escapeAttr(r.meal_type || '')}"
    data-recipe-time-required="${escapeAttr(r.time_required || '')}"
    data-recipe-calories="${r.calories == null ? '' : escapeAttr(String(r.calories))}"`;

  const labels = [
    r.time_required,
    r.calories == null || r.calories === '' ? '' : `${r.calories} kcal`,
    r.meal_category,
    r.meal_type,
    r.dish_type
  ].map(value => String(value || '').trim()).filter(Boolean);

  const tegel = (klassen, icoon, tekst, extra = '') => `
    <button type="button" class="compact-card-action ${klassen}" ${extra}>
      <img src="icons/${icoon}" alt="" class="compact-card-action-icon" aria-hidden="true" />
      <span class="compact-card-action-label">${tekst}</span>
    </button>`;

  const hasNote = !!getRecipeNote(recipeId, r.url || '');
  const tegels = [
    isInternetMode
      ? tegel('plan-internet-recipe-btn', 'menu-weekmenu.svg', 'Plannen', internetData)
      : tegel('plan-recipe-btn', 'menu-weekmenu.svg', 'Plannen', `data-recipe-id="${r.id}" data-recipe-title="${safeTitle}"`),
    tegel('shopping-list-option', 'menu-boodschappen.svg', 'Boodschappenlijst',
      `data-recipe-url="${safeUrl}" data-recipe-title="${safeTitle}" aria-label="Ingrediënten van ${safeTitle} op je boodschappenlijst zetten"`),
    isInternetMode
      ? tegel('save-internet-recipe-btn', 'menu-recept-toevoegen.svg', 'Bewaren', internetData)
      : '',
    importMode
      ? tegel('import-recipe-btn', 'menu-recept-toevoegen.svg', 'Importeren', `data-recipe-id="${r.id}" data-import-mode="${importMode}"`)
      : '',
    tegel(`compact-card-note${hasNote ? ' has-note' : ''}`, 'menu-notitie.svg', 'Notitie',
      `data-recipe-note-btn data-recipe-id="${recipeId}" data-recipe-url="${escapeAttr(safeUrl)}" data-recipe-title="${safeTitle}" aria-label="${hasNote ? 'Bewerk' : 'Voeg'} notitie ${hasNote ? 'voor' : 'toe aan'} ${safeTitle}"`)
  ].filter(Boolean);
  // Bij een oneven aantal wordt de laatste tegel breed (zie de CSS). Dat moet
  // Plannen zijn: die schuift dan naar achteren.
  if (tegels.length % 2 === 1) tegels.push(tegels.shift());

  return `
      <div class="recipe-card compact-card">
        <div class="result-image-cell" data-url="${safeUrl}" data-title="${safeTitle}">
          <div class="recipe-card-image-skeleton"></div>
        </div>
        <div class="compact-card-body">
          <h3 class="compact-card-title" title="${safeTitle}">${escapeHtml(r.title || 'Recept')}</h3>
          ${labels.length ? `<ul class="compact-card-labels">${labels.map(label => `<li>${escapeHtml(label)}</li>`).join('')}</ul>` : ''}
          <p class="recipe-link compact-card-link">${isOwn
            ? `<a href="${safeHref}" class="ext-link own-recipe-link">Bekijk&nbsp;recept</a>`
            : `<a href="${safeHref}" target="_blank" rel="noopener noreferrer" class="ext-link">
            Bekijk&nbsp;recept&nbsp;<img src="icons/externe-link.svg" alt="" class="recipe-link-ext-icon" /></a>`}</p>
          <div class="compact-card-actions" style="--tegels:${tegels.length}">${tegels.join('')}</div>
        </div>
      </div>`;
}

function buildRandomRecipeCardHtml(r, options = {}) {
  const isInternetMode = options.mode === 'internet';
  const guestBanner = (!isInternetMode && isGuestUser()) ? guestDemoBannerHtml() : '';
  return `${guestBanner}
    <div class="recipe-cards-container search-results single-result weekmenu-preview-cards">
      ${buildCompactRecipeCardHtml(r, options)}
    </div>`;
}

function showRandomResult(recipe, options = {}) {
  // Geen modal in de DOM? Val terug op de oude inline-weergave.
  if (!randomRecipeModal || !randomRecipeBody) {
    showRecipes([recipe], options);
    return;
  }
  const wasOpen = !randomRecipeModal.classList.contains('hidden');
  randomRecipeBody.innerHTML = buildRandomRecipeCardHtml(recipe, options);
  hydrateResultImages();
  setRandomSwipeEnabled(true);

  const kaart = randomRecipeBody.querySelector('.recipe-card');
  if (options.swap && kaart) {
    kaart.classList.add('is-swapping-in');
    kaart.addEventListener('animationend', () => kaart.classList.remove('is-swapping-in'), { once: true });
  }

  openRandomRecipeModal();
  if (!wasOpen) nudgeRandomSwipeOnce();
  prefetchNextRandomRecipe(recipe.url || '');
}

function showRandomMessage(message) {
  if (!randomRecipeModal || !randomRecipeBody) {
    resultDiv.innerHTML = `<p>${message}</p>`;
    return;
  }
  randomRecipeBody.innerHTML = `<p class="random-recipe-empty">${message}</p>`;
  // Zonder kaart valt er niets weg te swipen (bijv. bij een foutmelding).
  setRandomSwipeEnabled(false);
  openRandomRecipeModal();
}

closeRandomRecipeModalBtn?.addEventListener('click', closeRandomRecipeModalPanel);
randomRecipeModal?.addEventListener('click', e => {
  if (e.target === randomRecipeModal) closeRandomRecipeModalPanel();
});
document.addEventListener('keydown', e => {
  if (!randomRecipeModal || randomRecipeModal.classList.contains('hidden')) return;
  if (e.key === 'Escape') {
    closeRandomRecipeModalPanel();
    return;
  }
  // Pijltjestoetsen doen op de computer wat swipen op de telefoon doet.
  if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.target.closest?.('input, textarea, select')) {
    e.preventDefault();
    swipeToNextRandomRecipe(e.key === 'ArrowLeft' ? -1 : 1);
  }
});

/* — Swipen voor een ander recept —
   De popup is de bovenste kaart van een stapeltje: erachter steken twee kaarten
   een stukje uit, zodat je ziet dat er nog meer komen. Sleep je de kaart opzij,
   dan schuiven die mee naar voren; laat je ver genoeg (of met vaart) los, dan
   vliegt hij weg en komt het volgende recept naar voren. Omhoog en omlaag
   blijft gewoon scrollen; zie moveRandomSwipe voor hoe we dat onderscheiden. */
const randomSwipeStack = document.getElementById('randomSwipeStack');
const randomRecipePanel = randomSwipeStack?.querySelector('.random-recipe-modal-content');
const randomSwipeHint = document.getElementById('randomSwipeHint');
const SWIPE_FLING_MS = 260;
const SWIPE_SETTLE_MS = 380;
const SWIPE_SEEN_KEY = 'kookkeuze-random-swipe-seen';
let randomSwipe = null;
let randomSwipeBusy = false;
let randomSwipeSuppressClick = false;

function setRandomSwipeEnabled(enabled) {
  randomSwipeStack?.classList.toggle('can-swipe', enabled);
}

function canSwipeRandomRecipe() {
  return !!randomRecipePanel && !randomSwipeBusy && randomSwipeStack.classList.contains('can-swipe');
}

function hasSeenRandomSwipe() {
  try {
    return localStorage.getItem(SWIPE_SEEN_KEY) === '1';
  } catch {
    return true;
  }
}

function markRandomSwipeSeen() {
  try {
    localStorage.setItem(SWIPE_SEEN_KEY, '1');
  } catch {
    // Geen opslag (privévenster): dan wiebelt de kaart de volgende keer weer.
  }
}

// Wie nog nooit geswipet heeft, ziet de kaart na het openen één keer kort
// opzij wiebelen, zodat de kaart erachter even tevoorschijn komt.
function nudgeRandomSwipeOnce() {
  if (!randomRecipePanel || hasSeenRandomSwipe()) return;
  randomRecipePanel.classList.remove('is-nudging');
  setTimeout(() => {
    if (randomSwipe || randomSwipeBusy) return;
    randomRecipePanel.classList.add('is-nudging');
    randomRecipePanel.addEventListener('animationend', () => randomRecipePanel.classList.remove('is-nudging'), { once: true });
  }, 450);
}

function setRandomSwipeOffset(dx) {
  const breedte = randomRecipePanel.offsetWidth || 1;
  const voortgang = Math.min(Math.abs(dx) / (breedte * 0.5), 1);
  randomRecipePanel.style.transform = `translateX(${dx}px) rotate(${(dx / breedte) * 10}deg)`;
  randomSwipeStack.style.setProperty('--swipe-progress', voortgang.toFixed(3));
}

function resetRandomSwipeStyles() {
  randomRecipePanel.style.transform = '';
  randomRecipePanel.style.opacity = '';
  randomSwipeStack.style.setProperty('--swipe-progress', '0');
}

// Niet ver genoeg: de kaart veert terug op zijn plek.
function settleRandomSwipeBack() {
  randomSwipeStack.classList.add('is-settling');
  resetRandomSwipeStyles();
  setTimeout(() => randomSwipeStack.classList.remove('is-settling'), SWIPE_SETTLE_MS);
}

async function swipeToNextRandomRecipe(richting) {
  if (!canSwipeRandomRecipe()) return;
  randomSwipeBusy = true;
  markRandomSwipeSeen();
  closeAllRecipeExportMenus();
  randomRecipePanel.classList.remove('is-nudging');

  const volgende = takeRandomRecipe();
  const breedte = randomRecipePanel.offsetWidth || window.innerWidth;
  const weg = richting * (breedte + window.innerWidth * 0.4);

  randomSwipeStack.classList.remove('is-dragging', 'is-settling');
  randomSwipeStack.classList.add('is-flinging');
  // Eén frame wachten, zodat de transitie vanaf de huidige sleeppositie loopt.
  await new Promise(requestAnimationFrame);
  randomRecipePanel.style.transform = `translateX(${weg}px) rotate(${richting * 16}deg)`;
  randomRecipePanel.style.opacity = '0';
  randomSwipeStack.style.setProperty('--swipe-progress', '1');

  let binnen = false;
  volgende.then(() => { binnen = true; });
  await new Promise(resolve => setTimeout(resolve, SWIPE_FLING_MS));
  // Nog niet binnen (de voorlader was niet op tijd)? Dan draait er een
  // cirkeltje op de lege kaart, zodat hij niet dood aanvoelt.
  if (!binnen) randomSwipeStack.classList.add('is-waiting');
  const result = await volgende;
  randomSwipeStack.classList.remove('is-waiting');

  // De voorste lege kaart staat nu precies waar de popup stond. Zonder
  // overgang zetten we de popup terug en de stapel op zijn rustpositie: de
  // middelste kaart neemt dan de plek van de voorste in, dus dat zie je niet.
  // Alleen de achterste kaart is nieuw; die komt er zacht bij.
  randomSwipeStack.classList.remove('is-flinging');
  resetRandomSwipeStyles();
  randomRecipePanel.scrollTop = 0;
  randomSwipeBusy = false;
  // Tijdens het wegvliegen gesloten? Dan niet stiekem weer openen.
  if (randomRecipeModal.classList.contains('hidden') || randomRecipeModal.classList.contains('closing')) return;
  presentRandomResult(result, { swap: true });
  randomSwipeStack.classList.remove('is-refilling');
  void randomSwipeStack.offsetWidth;
  randomSwipeStack.classList.add('is-refilling');
  setTimeout(() => randomSwipeStack.classList.remove('is-refilling'), SWIPE_SETTLE_MS);
}

function randomSwipeVelocity(samples) {
  const laatste = samples[samples.length - 1];
  const eerste = samples.find(s => laatste.t - s.t <= 100) || samples[0];
  const dt = laatste.t - eerste.t;
  return dt > 0 ? (laatste.x - eerste.x) / dt : 0;
}

// Een vinger beweegt zelden precies horizontaal. Daarom beslissen we na de
// eerste paar pixels zelf of het swipen of scrollen is, met een voorkeur voor
// swipen: alles tot ~55° van horizontaal telt als swipe. Pas als het echt
// omhoog of omlaag gaat, mag de browser scrollen.
// Klein houden: we moeten beslissen voordat de browser zelf gaat scrollen.
const SWIPE_DECIDE_PX = 6;
const SWIPE_HORIZONTAL_BIAS = 0.7;

function beginRandomSwipe(id, x, y, t, target) {
  if (!canSwipeRandomRecipe()) return;
  if (target.closest('.modal-close, .recipe-export-dropdown, input, textarea, select')) return;
  randomRecipePanel.classList.remove('is-nudging');
  randomSwipe = { id, x0: x, y0: y, dx: 0, locked: false, samples: [{ x, t }] };
}

// Geeft true terug zolang wij de beweging hebben (dan mag de browser niet
// scrollen), false als het scrollen is of nog niet beslist.
function moveRandomSwipe(x, y, t, onLock) {
  const dx = x - randomSwipe.x0;
  const dy = y - randomSwipe.y0;

  if (!randomSwipe.locked) {
    if (Math.hypot(dx, dy) < SWIPE_DECIDE_PX) return false;
    if (Math.abs(dx) < Math.abs(dy) * SWIPE_HORIZONTAL_BIAS) {
      randomSwipe = null;
      return false;
    }
    randomSwipe.locked = true;
    onLock?.();
    randomSwipeStack.classList.add('is-dragging');
    window.getSelection?.()?.removeAllRanges();
    closeAllRecipeExportMenus();
  }

  randomSwipe.dx = dx;
  randomSwipe.samples.push({ x, t });
  if (randomSwipe.samples.length > 8) randomSwipe.samples.shift();
  setRandomSwipeOffset(dx);
  return true;
}

function endRandomSwipe(geannuleerd) {
  const swipe = randomSwipe;
  randomSwipe = null;
  if (!swipe || !swipe.locked) return;

  randomSwipeStack.classList.remove('is-dragging');
  // De klik die na het loslaten volgt, mag geen link of knop op de kaart raken.
  randomSwipeSuppressClick = true;
  setTimeout(() => { randomSwipeSuppressClick = false; }, 80);

  const breedte = randomRecipePanel.offsetWidth || 1;
  const snelheid = randomSwipeVelocity(swipe.samples);
  const verGenoeg = Math.abs(swipe.dx) > breedte * 0.28;
  const snelGenoeg = Math.abs(snelheid) > 0.45 && Math.abs(swipe.dx) > 30
    && Math.sign(snelheid) === Math.sign(swipe.dx);

  if (!geannuleerd && (verGenoeg || snelGenoeg)) {
    swipeToNextRandomRecipe(Math.sign(swipe.dx) || 1);
  } else {
    settleRandomSwipeBack();
  }
}

// Vinger: touch-events, want alleen daar kunnen we het scrollen nog
// tegenhouden nadat we hebben gezien welke kant de beweging op gaat. Met
// pointer-events beslist de browser dat zelf, en die kiest bij een schuine
// veeg te snel voor scrollen.
function findRandomSwipeTouch(e) {
  return randomSwipe && [...e.changedTouches].find(touch => touch.identifier === randomSwipe.id);
}

randomRecipePanel?.addEventListener('touchstart', e => {
  if (e.touches.length !== 1) {
    // Tweede vinger erbij (inzoomen): dan is het geen swipe meer.
    if (randomSwipe) endRandomSwipe(true);
    return;
  }
  const touch = e.changedTouches[0];
  beginRandomSwipe(touch.identifier, touch.clientX, touch.clientY, e.timeStamp, e.target);
}, { passive: true });

randomRecipePanel?.addEventListener('touchmove', e => {
  const touch = findRandomSwipeTouch(e);
  if (!touch) return;
  if (moveRandomSwipe(touch.clientX, touch.clientY, e.timeStamp) && e.cancelable) {
    e.preventDefault();
  }
}, { passive: false });

randomRecipePanel?.addEventListener('touchend', e => {
  if (findRandomSwipeTouch(e)) endRandomSwipe(false);
});

randomRecipePanel?.addEventListener('touchcancel', e => {
  if (findRandomSwipeTouch(e)) endRandomSwipe(true);
});

// Muis en pen: pointer-events, met capture zodat slepen buiten de kaart
// gewoon doorloopt.
randomRecipePanel?.addEventListener('pointerdown', e => {
  if (e.pointerType === 'touch') return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  beginRandomSwipe(e.pointerId, e.clientX, e.clientY, e.timeStamp, e.target);
});

randomRecipePanel?.addEventListener('pointermove', e => {
  if (e.pointerType === 'touch' || !randomSwipe || e.pointerId !== randomSwipe.id) return;
  moveRandomSwipe(e.clientX, e.clientY, e.timeStamp, () => {
    try {
      randomRecipePanel.setPointerCapture(e.pointerId);
    } catch {
      // Pointer al weg (of geen echte); slepen werkt ook zonder capture.
    }
  });
});

randomRecipePanel?.addEventListener('pointerup', e => {
  if (e.pointerType !== 'touch' && randomSwipe?.id === e.pointerId) endRandomSwipe(false);
});
randomRecipePanel?.addEventListener('pointercancel', e => {
  if (e.pointerType !== 'touch' && randomSwipe?.id === e.pointerId) endRandomSwipe(true);
});

randomRecipePanel?.addEventListener('click', e => {
  if (!randomSwipeSuppressClick) return;
  e.preventDefault();
  e.stopPropagation();
}, true);

// Zonder dit sleept de browser op de computer de foto of link mee.
randomRecipePanel?.addEventListener('dragstart', e => e.preventDefault());

// Het hintje is ook een knop: voor wie niet kan of wil swipen.
randomSwipeHint?.addEventListener('click', () => swipeToNextRandomRecipe(-1));

async function fetchRecipeIngredients(recipeUrl) {
  // Bij een eigen recept staan de ingredienten al in onze eigen database; die
  // hoeven we niet van een externe pagina te schrapen.
  if (isOwnRecipeUrl(recipeUrl)) {
    const res = await fetch(`${API_BASE}/api/recipes/own/${getOwnRecipeId(recipeUrl)}`, {
      headers: authHeaders()
    });
    const data = await res.json().catch(() => ({}));
    const ingredients = String(data.ingredients || '')
      .split(/\r?\n/)
      .map(line => line.replace(/^\s*[-*•]\s*/, '').trim())
      .filter(Boolean);
    return { ingredients };
  }

  const res = await fetch(`${API_BASE}/api/recipe-info?url=${encodeURIComponent(recipeUrl)}`, {
    headers: authHeaders()
  });
  return res.json();
}

function buildShoppingListText(title, items) {
  const safeTitle = title || 'Recept';
  return [`Boodschappenlijst voor ${safeTitle}`, '', ...items.map(item => `- ${item}`)].join('\n');
}

const recipeNoteModal = document.getElementById('recipeNoteModal');
const closeRecipeNoteModal = document.getElementById('closeRecipeNoteModal');
const recipeNoteModalRecipeTitle = document.getElementById('recipeNoteModalRecipeTitle');
const recipeNoteTextarea = document.getElementById('recipeNoteTextarea');
const recipeNoteSaveBtn = document.getElementById('recipeNoteSaveBtn');
const recipeNoteDeleteBtn = document.getElementById('recipeNoteDeleteBtn');
let recipeNoteModalState = {
  recipeId: '',
  recipeUrl: '',
  recipeTitle: 'Recept'
};

function refreshRecipeNoteButtons() {
  document.querySelectorAll('[data-recipe-note-btn]').forEach(btn => {
    const recipeId = btn.dataset.recipeId || '';
    const recipeUrl = decodeURIComponent(btn.dataset.recipeUrl || '');
    const recipeTitle = btn.dataset.recipeTitle || 'Recept';
    const hasNote = !!getRecipeNote(recipeId, recipeUrl);
    btn.classList.toggle('has-note', hasNote);
    const label = hasNote ? `Bewerk notitie voor ${recipeTitle}` : `Voeg notitie toe aan ${recipeTitle}`;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
  });
}

function closeRecipeNoteModalPanel() {
  hideModal(recipeNoteModal);
  recipeNoteModal?.setAttribute('aria-hidden', 'true');
}

function openRecipeNoteModal(recipeId, recipeUrl, recipeTitle) {
  recipeNoteModalState = {
    recipeId: recipeId || '',
    recipeUrl: recipeUrl || '',
    recipeTitle: recipeTitle || 'Recept'
  };
  if (recipeNoteModalRecipeTitle) {
    recipeNoteModalRecipeTitle.textContent = recipeNoteModalState.recipeTitle;
  }
  const currentNote = getRecipeNote(recipeNoteModalState.recipeId, recipeNoteModalState.recipeUrl);
  if (recipeNoteTextarea) {
    recipeNoteTextarea.value = currentNote;
  }
  recipeNoteDeleteBtn?.classList.toggle('hidden', !currentNote);
  recipeNoteModal?.classList.remove('hidden');
  recipeNoteModal?.setAttribute('aria-hidden', 'false');
  requestAnimationFrame(() => recipeNoteTextarea?.focus());
}

closeRecipeNoteModal?.addEventListener('click', closeRecipeNoteModalPanel);
recipeNoteModal?.addEventListener('click', e => {
  if (e.target === recipeNoteModal) closeRecipeNoteModalPanel();
});
recipeNoteSaveBtn?.addEventListener('click', async () => {
  if (recipeNoteSaveBtn) recipeNoteSaveBtn.disabled = true;
  if (recipeNoteDeleteBtn) recipeNoteDeleteBtn.disabled = true;
  try {
    await saveRecipeNote(recipeNoteModalState.recipeId, recipeNoteModalState.recipeUrl, recipeNoteTextarea?.value || '');
    refreshRecipeNoteButtons();
    recipeNoteDeleteBtn?.classList.toggle('hidden', !getRecipeNote(recipeNoteModalState.recipeId, recipeNoteModalState.recipeUrl));
    closeRecipeNoteModalPanel();
    if (typeof showRecipeAddedToast === 'function') {
      showRecipeAddedToast('Notitie opgeslagen.');
    }
  } catch (err) {
    console.error(err);
    showRecipeAddedToast(err.message || 'Kon notitie niet opslaan.', 'error');
  } finally {
    if (recipeNoteSaveBtn) recipeNoteSaveBtn.disabled = false;
    if (recipeNoteDeleteBtn) recipeNoteDeleteBtn.disabled = false;
  }
});
recipeNoteDeleteBtn?.addEventListener('click', async () => {
  if (recipeNoteSaveBtn) recipeNoteSaveBtn.disabled = true;
  if (recipeNoteDeleteBtn) recipeNoteDeleteBtn.disabled = true;
  try {
    await saveRecipeNote(recipeNoteModalState.recipeId, recipeNoteModalState.recipeUrl, '');
    if (recipeNoteTextarea) recipeNoteTextarea.value = '';
    refreshRecipeNoteButtons();
    recipeNoteDeleteBtn?.classList.add('hidden');
    closeRecipeNoteModalPanel();
    if (typeof showRecipeAddedToast === 'function') {
      showRecipeAddedToast('Notitie verwijderd.');
    }
  } catch (err) {
    console.error(err);
    showRecipeAddedToast(err.message || 'Kon notitie niet verwijderen.', 'error');
  } finally {
    if (recipeNoteSaveBtn) recipeNoteSaveBtn.disabled = false;
    if (recipeNoteDeleteBtn) recipeNoteDeleteBtn.disabled = false;
  }
});

async function copyTextToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_err) {
      // val terug op execCommand
    }
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.top = '0';
  document.body.appendChild(textarea);
  textarea.select();

  try {
    return document.execCommand('copy');
  } catch (_err) {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}

async function openNotesExport(recipeUrl, recipeTitle) {
  try {
    const data = await fetchRecipeIngredients(recipeUrl);
    const ingredients = Array.isArray(data.ingredients) ? data.ingredients.filter(Boolean) : [];
    const exportText = buildShoppingListText(
      recipeTitle || 'Recept',
      ingredients.length ? ingredients : ['Er konden geen ingrediënten automatisch worden opgehaald.']
    );

    if (navigator.share) {
      await navigator.share({
        title: recipeTitle || 'Boodschappenlijst',
        text: exportText
      });
      if (typeof showRecipeAddedToast === 'function') {
        showRecipeAddedToast('Deelmenu geopend voor Notities.');
      }
      return;
    }

    const copied = await copyTextToClipboard(exportText);
    if (copied) {
      if (typeof showRecipeAddedToast === 'function') {
        showRecipeAddedToast('Lijst gekopieerd voor Notities.');
      }
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    console.error(err);
    if (typeof showRecipeAddedToast === 'function') {
      showRecipeAddedToast('Export naar Notities lukte niet.');
    }
  }
}

function findRecipeInDatabase(url) {
  if (!url) return null;
  const decoded = decodeURIComponent(url);
  // Een overgenomen recept heeft een eigen adres; de originele link staat dan
  // als bron (source_note).
  return (plannerRecipes || []).find(r => [r.url, r.source_note].some(link => link === url || link === decoded)) || null;
}

function closeAllRecipeExportMenus(exceptMenu = null) {
  document.querySelectorAll('[data-export-menu]').forEach(menu => {
    const shouldKeepOpen = exceptMenu && menu === exceptMenu;
    menu.classList.toggle('hidden', !shouldKeepOpen);
    const wrapper = menu.closest('.recipe-export-menu');
    const trigger = wrapper?.querySelector('[data-export-toggle]');
    trigger?.setAttribute('aria-expanded', shouldKeepOpen ? 'true' : 'false');
    wrapper?.classList.toggle('is-open', !!shouldKeepOpen);
    // De kaart klipt zijn inhoud af; zolang het menu openstaat moet dat even
    // niet, anders valt de onderste optie weg.
    menu.closest('.recipe-card')?.classList.toggle('has-open-export', !!shouldKeepOpen);
  });
}

document.addEventListener('click', e => {
  if (e.target.closest('.recipe-export-menu')) return;
  closeAllRecipeExportMenus();
});

async function onRecipeCardClick(e) {
  const noteBtn = e.target.closest('[data-recipe-note-btn]');
  if (noteBtn) {
    const recipeUrl = decodeURIComponent(noteBtn.dataset.recipeUrl || '');
    await ensureRecipeNotesLoaded();
    openRecipeNoteModal(noteBtn.dataset.recipeId || '', recipeUrl, noteBtn.dataset.recipeTitle || 'Recept');
    return;
  }

  const exportToggle = e.target.closest('[data-export-toggle]');
  if (exportToggle) {
    const wrapper = exportToggle.closest('.recipe-export-menu');
    const menu = wrapper?.querySelector('[data-export-menu]');
    if (!menu) return;
    const willOpen = menu.classList.contains('hidden');
    closeAllRecipeExportMenus(willOpen ? menu : null);
    return;
  }

  const listBtn = e.target.closest('.shopping-list-option');
  if (listBtn) {
    const recipeUrl = decodeURIComponent(listBtn.dataset.recipeUrl || '');
    closeAllRecipeExportMenus();
    openIngredientPickerForRecipe(recipeUrl, listBtn.dataset.recipeTitle || 'Recept');
    return;
  }

  const notesBtn = e.target.closest('.notes-export-option');
  if (notesBtn) {
    const recipeUrl = decodeURIComponent(notesBtn.dataset.recipeUrl || '');
    closeAllRecipeExportMenus();
    openNotesExport(recipeUrl, notesBtn.dataset.recipeTitle || 'Recept');
    return;
  }

  const saveInternetBtn = e.target.closest('.save-internet-recipe-btn');
  if (saveInternetBtn) {
    closeAllRecipeExportMenus();
    const recipe = getInternetRecipePayloadFromElement(saveInternetBtn);
    const existing = findRecipeInDatabase(recipe?.url);
    if (existing) {
      showRecipeAddedToast('Recept staat al in je kookboek.');
      return;
    }
    openSaveInternetRecipeModal(recipe, async (filledRecipe) => {
      const saved = await ensureInternetRecipeSaved(filledRecipe);
      if (!saved) return;
      showRecipeAddedToast(saved.alreadyExists ? 'Recept staat al in je kookboek.' : 'Recept toegevoegd aan je kookboek.');
      const previewRecipe = {
        id: saved.id || '',
        title: filledRecipe.title || 'Recept',
        url: saved.url || filledRecipe.url || '',
        dish_type: filledRecipe.dish_type || '',
        meal_category: filledRecipe.meal_category || '',
        meal_type: filledRecipe.meal_type || '',
        time_required: filledRecipe.time_required || '',
        calories: filledRecipe.calories
      };
      if (previewRecipe.id && previewRecipe.url) {
        transitionFromToastToRecipePreview(previewRecipe);
      }
    });
    return;
  }

  const planInternetBtn = e.target.closest('.plan-internet-recipe-btn');
  if (planInternetBtn) {
    closeAllRecipeExportMenus();
    const recipe = getInternetRecipePayloadFromElement(planInternetBtn);
    const existing = findRecipeInDatabase(recipe?.url);
    if (existing) {
      plannerSuggestedDay = null;
      plannerSuggestedSlot = null;
      openAssignModalForRecipe(existing.id, existing.title || recipe?.title || 'Recept');
      return;
    }
    openSaveInternetRecipeModal(recipe, async (filledRecipe) => {
      const saved = await ensureInternetRecipeSaved(filledRecipe);
      if (!saved?.id) return;
      plannerSuggestedDay = null;
      plannerSuggestedSlot = null;
      openAssignModalForRecipe(saved.id, filledRecipe?.title || 'Recept');
    });
    return;
  }

  const importBtn = e.target.closest('.import-recipe-btn');
  if (importBtn) {
    closeAllRecipeExportMenus();
    handleImportRecipe(importBtn.dataset.recipeId, importBtn.dataset.importMode || '');
    return;
  }
  const btn = e.target.closest('.plan-recipe-btn');
  if (!btn) return;
  closeAllRecipeExportMenus();
  plannerSuggestedDay = null;
  plannerSuggestedSlot = null;
  openAssignModalForRecipe(btn.dataset.recipeId, btn.dataset.recipeTitle);
}

// Zelfde kaartacties (boodschappenlijst, notities, plannen, opslaan) zowel in
// de zoekresultaten als in de random-popup.
resultDiv?.addEventListener('click', onRecipeCardClick);
randomRecipeModal?.addEventListener('click', onRecipeCardClick);

/* ========= BOODSCHAPPENLIJST =========
   De lijst hangt aan de actieve database: in een gezamenlijke database werken
   alle leden aan dezelfde lijst. Ingrediënten komen binnen via de picker
   (per recept of voor een hele week), losse producten via het invoerveld. */

const shoppingListModal = document.getElementById('shoppingListModal');
const closeShoppingListModalBtn = document.getElementById('closeShoppingListModal');
const shoppingListScope = document.getElementById('shoppingListScope');
const shoppingListBody = document.getElementById('shoppingListBody');
const shoppingListAddForm = document.getElementById('shoppingListAddForm');
const shoppingListAddInput = document.getElementById('shoppingListAddInput');
const shoppingListClearAllBtn = document.getElementById('shoppingListClearAllBtn');


let shoppingListItems = [];
let shoppingListLoaded = false;
let shoppingReorderTimer = null;
// Meekijken met anderen op een gedeelde lijst (zie syncShoppingListFromServer).
const SHOPPING_SYNC_MS = 3000;
const SHOPPING_LOCAL_QUIET_MS = 1500;
let shoppingSyncTimer = null;
let shoppingSyncBusy = false;
let shoppingLastLocalChange = 0;


function clearShoppingListCache() {
  stopShoppingListSync();
  shoppingListItems = [];
  shoppingListLoaded = false;
  hideModal(shoppingListModal);
  shoppingListModal?.setAttribute('aria-hidden', 'true');
}

function getActiveDatabaseRecord() {
  const activeId = getActiveDatabaseOwnerId();
  return accessibleDatabases.find(db => Number(db.owner_user_id) === Number(activeId)) || null;
}

function renderShoppingListScope() {
  if (!shoppingListScope) return;
  const db = getActiveDatabaseRecord();
  if (!db) {
    shoppingListScope.textContent = '';
    return;
  }
  shoppingListScope.textContent = db.is_personal ? '' : `Gedeeld · ${kookboekNaam(db.database_name)}`;
}

async function shoppingListRequest(path, options = {}) {
  const params = new URLSearchParams();
  appendActiveDatabaseParam(params);
  const query = params.toString();
  const res = await fetch(`${API_BASE}${path}${query ? `${path.includes('?') ? '&' : '?'}${query}` : ''}`, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...authHeaders()
    }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Er ging iets mis met je boodschappenlijst.');
  return data;
}

async function loadShoppingList(force = false) {
  if (!getValidToken()) {
    shoppingListItems = [];
    shoppingListLoaded = false;
    return shoppingListItems;
  }
  if (shoppingListLoaded && !force) return shoppingListItems;

  const rows = await shoppingListRequest('/api/shopping-list');
  shoppingListItems = Array.isArray(rows) ? rows : [];
  shoppingListLoaded = true;
  return shoppingListItems;
}

function renderShoppingList() {
  if (!shoppingListBody) return;
  clearTimeout(shoppingReorderTimer);
  renderShoppingListScope();

  const open = shoppingListItems.filter(item => !item.is_checked);
  const done = shoppingListItems.filter(item => !!item.is_checked);

  shoppingListClearAllBtn?.classList.toggle('hidden', !shoppingListItems.length);

  if (!shoppingListItems.length) {
    shoppingListBody.innerHTML = '<p class="shopping-empty">Nog niets op de lijst</p>';
    return;
  }

  // Het bronrecept alleen tonen als de lijst er meer dan een bevat; anders is
  // het bij elke regel dezelfde ruis.
  const sources = new Set(shoppingListItems.map(item => item.source_title).filter(Boolean));
  const showSource = sources.size > 1;

  const renderRow = item => `
    <li class="shopping-row${item.is_checked ? ' is-done' : ''}">
      <button type="button" class="shopping-row-main" data-shopping-toggle data-item-id="${item.id}"
              aria-pressed="${item.is_checked ? 'true' : 'false'}"
              aria-label="${escapeAttr(item.name)}">
        <span class="shopping-check" aria-hidden="true"><i class="fas fa-check"></i></span>
        <span class="shopping-row-text">
          <span class="shopping-row-name">${escapeHtml(item.name)}</span>
          ${showSource && item.source_title ? `<span class="shopping-row-sub">${escapeHtml(item.source_title)}</span>` : ''}
        </span>
      </button>
      <button type="button" class="shopping-row-remove" data-shopping-remove data-item-id="${item.id}"
              aria-label="Verwijder ${escapeAttr(item.name)}">
        <i class="fas fa-times" aria-hidden="true"></i>
      </button>
    </li>`;

  const section = (title, rows, action = '') => `
    <section class="shopping-section">
      ${title || action ? `<div class="shopping-section-head">
        <h4 class="shopping-section-title">${escapeHtml(title)}</h4>
        ${action}
      </div>` : ''}
      <ul class="shopping-rows">${rows}</ul>
    </section>`;

  const groups = IngredientPicker.groupByCategory(open, item => item.name);
  let html = groups
    .map(group => section(groups.length > 1 ? group.label : '', group.entries.map(renderRow).join('')))
    .join('');

  if (done.length) {
    html += section(
      'Voltooid',
      done.map(renderRow).join(''),
      '<button type="button" class="shopping-text-btn" data-clear-checked>Wis</button>'
    );
  }

  shoppingListBody.innerHTML = html;
}

async function openShoppingListModal() {
  if (!getValidToken()) {
    showRecipeAddedToast('Log in om je boodschappenlijst te gebruiken.', 'error');
    return;
  }
  shoppingListModal?.classList.remove('hidden');
  shoppingListModal?.setAttribute('aria-hidden', 'false');
  if (shoppingListBody && !shoppingListLoaded) {
    shoppingListBody.innerHTML = '<p class="shopping-empty">Bezig met laden…</p>';
  }
  try {
    await loadShoppingList(true);
    renderShoppingList();
  } catch (err) {
    console.error(err);
    if (shoppingListBody) {
      shoppingListBody.innerHTML = '<p class="shopping-empty">Kon de lijst niet laden</p>';
    }
  }
  startShoppingListSync();
}

function closeShoppingListModalPanel() {
  stopShoppingListSync();
  hideModal(shoppingListModal);
  shoppingListModal?.setAttribute('aria-hidden', 'true');
}

/* — Meekijken met anderen —
   Doe je samen boodschappen in een gedeeld kookboek, dan moet je zien wat de
   ander afvinkt, weghaalt of toevoegt. Zolang de lijst openstaat en de app in
   beeld is, halen we elke paar seconden de laatste stand op, en meteen als je
   telefoon terugkomt uit de achtergrond. Alleen bij een echt verschil tekenen
   we de lijst opnieuw, met behoud van je scrollpositie. Vlak na een eigen
   aanpassing wachten we even, zodat je net gezette vinkje niet terugspringt
   voordat de server het heeft. */

function markShoppingLocalChange() {
  shoppingLastLocalChange = Date.now();
}

function isShoppingListOpen() {
  return !!shoppingListModal && !shoppingListModal.classList.contains('hidden')
    && !shoppingListModal.classList.contains('closing');
}

function shoppingListSignature(items) {
  return items
    .map(item => `${item.id}:${item.is_checked ? 1 : 0}:${item.name}:${item.source_title || ''}`)
    .join('|');
}

async function syncShoppingListFromServer() {
  if (shoppingSyncBusy || !isShoppingListOpen() || document.hidden || !getValidToken()) return;
  if (Date.now() - shoppingLastLocalChange < SHOPPING_LOCAL_QUIET_MS) return;
  shoppingSyncBusy = true;
  try {
    const rows = await shoppingListRequest('/api/shopping-list');
    const next = Array.isArray(rows) ? rows : [];
    // Intussen zelf iets aangepast of de lijst gesloten? Dan deze ronde laten.
    if (!isShoppingListOpen() || Date.now() - shoppingLastLocalChange < SHOPPING_LOCAL_QUIET_MS) return;
    if (shoppingListSignature(next) === shoppingListSignature(shoppingListItems)) return;

    const bekendeIds = new Set(shoppingListItems.map(item => Number(item.id)));
    const scrollTop = shoppingListBody?.scrollTop || 0;
    shoppingListItems = next;
    shoppingListLoaded = true;
    renderShoppingList();
    if (shoppingListBody) shoppingListBody.scrollTop = scrollTop;

    // Wat een ander net toevoegde, komt er zacht bij.
    shoppingListBody?.querySelectorAll('[data-shopping-toggle]').forEach(btn => {
      if (!bekendeIds.has(Number(btn.dataset.itemId))) {
        btn.closest('.shopping-row')?.classList.add('is-arriving');
      }
    });
  } catch (err) {
    // Even geen verbinding: de volgende ronde proberen we het gewoon opnieuw.
    console.warn('Boodschappenlijst bijwerken mislukt:', err.message);
  } finally {
    shoppingSyncBusy = false;
  }
}

function startShoppingListSync() {
  stopShoppingListSync();
  shoppingSyncTimer = setInterval(syncShoppingListFromServer, SHOPPING_SYNC_MS);
}

function stopShoppingListSync() {
  clearInterval(shoppingSyncTimer);
  shoppingSyncTimer = null;
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) syncShoppingListFromServer();
});
window.addEventListener('focus', syncShoppingListFromServer);

async function openIngredientPickerForRecipe(recipeUrl, recipeTitle) {
  if (!getValidToken()) {
    showRecipeAddedToast('Log in om je boodschappenlijst te gebruiken.', 'error');
    return;
  }
  const title = recipeTitle || 'Recept';
  IngredientPicker.showLoading(title);
  try {
    const data = await fetchRecipeIngredients(recipeUrl);
    const ingredients = Array.isArray(data.ingredients) ? data.ingredients.filter(Boolean) : [];
    IngredientPicker.open({
      subtitle: title,
      items: ingredients.map(name => ({ name, source_title: title })),
      onConfirm: addChosenIngredientsToList
    });
  } catch (err) {
    console.error(err);
    IngredientPicker.close();
    showRecipeAddedToast('Kon de ingrediënten van dit recept niet ophalen.', 'error');
  }
}

// Wordt aangeroepen als je in het kiesvenster op 'Toevoegen' tikt. Geeft false
// terug bij een fout, zodat het venster blijft staan en je het opnieuw kunt
// proberen zonder je uitgevinkte regels kwijt te raken.
async function addChosenIngredientsToList(chosen) {
  markShoppingLocalChange();
  try {
    const data = await shoppingListRequest('/api/shopping-list', {
      method: 'POST',
      body: JSON.stringify({ items: chosen })
    });
    shoppingListItems = Array.isArray(data.items) ? data.items : shoppingListItems;
    shoppingListLoaded = true;
    renderShoppingList();
    showRecipeAddedToast(`${chosen.length} product${chosen.length === 1 ? '' : 'en'} op je boodschappenlijst gezet.`);
    return true;
  } catch (err) {
    console.error(err);
    showRecipeAddedToast(err.message || 'Toevoegen aan de boodschappenlijst mislukte.', 'error');
    return false;
  }
}

/* — Koppelingen — */

shoppingListMenuBtn?.addEventListener('click', openShoppingListModal);
mobileShoppingListMenuBtn?.addEventListener('click', () => {
  closeMobileHeaderMenu();
  openShoppingListModal();
});
closeShoppingListModalBtn?.addEventListener('click', closeShoppingListModalPanel);
shoppingListModal?.addEventListener('click', e => {
  if (e.target === shoppingListModal) closeShoppingListModalPanel();
});


document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  // Het kiesvenster sluit zichzelf al; de boodschappenlijst eronder blijft dan
  // staan, zodat een Escape niet twee vensters tegelijk wegklikt.
  if (IngredientPicker.isOpen()) return;
  if (shoppingListModal && !shoppingListModal.classList.contains('hidden')) {
    closeShoppingListModalPanel();
  }
});


shoppingListAddForm?.addEventListener('submit', async e => {
  e.preventDefault();
  const name = String(shoppingListAddInput?.value || '').trim();
  if (!name) return;
  markShoppingLocalChange();
  try {
    const data = await shoppingListRequest('/api/shopping-list', {
      method: 'POST',
      body: JSON.stringify({ items: [{ name }] })
    });
    shoppingListItems = Array.isArray(data.items) ? data.items : shoppingListItems;
    shoppingListLoaded = true;
    if (shoppingListAddInput) shoppingListAddInput.value = '';
    renderShoppingList();
  } catch (err) {
    console.error(err);
    showRecipeAddedToast(err.message || 'Toevoegen mislukte.', 'error');
  }
});

shoppingListBody?.addEventListener('click', async e => {
  if (e.target.closest('[data-clear-checked]')) {
    clearShoppingList('checked');
    return;
  }

  const toggleBtn = e.target.closest('[data-shopping-toggle]');
  if (toggleBtn) {
    const itemId = Number(toggleBtn.dataset.itemId);
    const item = shoppingListItems.find(row => Number(row.id) === itemId);
    if (!item) return;
    const nextChecked = !item.is_checked;
    item.is_checked = nextChecked;
    markShoppingLocalChange();

    // Direct de rij zelf omzetten in plaats van de hele lijst opnieuw te tekenen:
    // je ziet het vinkje landen op het moment dat je tikt. Pas daarna verspringt
    // de regel naar Voltooid, zodat de beweging navolgbaar blijft.
    const row = toggleBtn.closest('.shopping-row');
    row?.classList.toggle('is-done', nextChecked);
    toggleBtn.setAttribute('aria-pressed', nextChecked ? 'true' : 'false');
    clearTimeout(shoppingReorderTimer);
    shoppingReorderTimer = setTimeout(renderShoppingList, 340);

    try {
      await shoppingListRequest(`/api/shopping-list/${itemId}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_checked: nextChecked })
      });
      // Pas vanaf nu staat het ook op de server: dan pas weer meekijken.
      markShoppingLocalChange();
    } catch (err) {
      console.error(err);
      item.is_checked = !nextChecked;
      clearTimeout(shoppingReorderTimer);
      renderShoppingList();
      showRecipeAddedToast(err.message || 'Afvinken mislukte.', 'error');
    }
    return;
  }

  const removeBtn = e.target.closest('[data-shopping-remove]');
  if (!removeBtn) return;
  const itemId = Number(removeBtn.dataset.itemId);
  markShoppingLocalChange();
  const previous = shoppingListItems;
  shoppingListItems = shoppingListItems.filter(row => Number(row.id) !== itemId);
  renderShoppingList();
  try {
    await shoppingListRequest(`/api/shopping-list/${itemId}`, { method: 'DELETE' });
    markShoppingLocalChange();
  } catch (err) {
    console.error(err);
    shoppingListItems = previous;
    renderShoppingList();
    showRecipeAddedToast(err.message || 'Verwijderen mislukte.', 'error');
  }
});

async function clearShoppingList(scope) {
  markShoppingLocalChange();
  try {
    await shoppingListRequest('/api/shopping-list/clear', {
      method: 'POST',
      body: JSON.stringify({ scope })
    });
    await loadShoppingList(true);
    renderShoppingList();
  } catch (err) {
    console.error(err);
    showRecipeAddedToast(err.message || 'Legen van de lijst mislukte.', 'error');
  }
}

shoppingListClearAllBtn?.addEventListener('click', async () => {
  if (!shoppingListItems.length) return;
  const bevestigd = await openConfirmModal({
    title: 'Lijst legen?',
    message: 'Alle producten verdwijnen van de lijst, ook de afgevinkte.',
    confirmLabel: 'Legen',
    danger: true
  });
  if (bevestigd) clearShoppingList('all');
});

/* ========= WEEKMENU PLANNER ========= */
const weekmenuGrid = document.getElementById('weekmenuGrid');
const weekLabel = document.getElementById('weekLabel');
const weekPrevBtn = document.getElementById('weekPrevBtn');
const weekNextBtn = document.getElementById('weekNextBtn');
const weekmenuSearchInput = document.getElementById('weekmenuSearchInput');
const weekmenuSearchResults = document.getElementById('weekmenuSearchResults');
const weekmenuSearchPagination = document.getElementById('weekmenuSearchPagination');
const weekmenuSearchModal = document.getElementById('weekmenuSearchModal');
const closeWeekmenuSearchModalBtn = document.getElementById('closeWeekmenuSearchModal');
const weekmenuSearchModalSub = document.getElementById('weekmenuSearchModalSub');
const assignModal = document.getElementById('assignModal');
const closeAssignModal = document.getElementById('closeAssignModal');
const assignModalRecipeTitle = document.getElementById('assignModalRecipeTitle');
const assignCalendarPicker = document.getElementById('assignCalendarPicker');
const assignModalSaveBtn = document.getElementById('assignModalSaveBtn');
const weekmenuPreviewModal = document.getElementById('weekmenuPreviewModal');
const closeWeekmenuPreviewModal = document.getElementById('closeWeekmenuPreviewModal');
const weekmenuPreviewBody = document.getElementById('weekmenuPreviewBody');

weekmenuGrid?.addEventListener('click', e => {
  const previewBtn = e.target.closest('.weekmenu-preview-btn');
  if (!previewBtn) return;
  openWeekmenuPreviewModal(previewBtn.dataset.recipeId, {
    url: decodeURIComponent(previewBtn.dataset.recipeUrl || ''),
    title: previewBtn.dataset.recipeTitle || 'Recept'
  });
});

const plannerDays = ['Maandag', 'Dinsdag', 'Woensdag', 'Donderdag', 'Vrijdag', 'Zaterdag', 'Zondag'];
// 12 deelt zowel door 3 (brede schermen) als door 2 (tablet), zodat een volle
// pagina niet eindigt met een rij waar maar één recept in staat.
const WEEKMENU_SEARCH_PAGE_SIZE = 12;
let plannerWeekStart = null;
let plannerInitialized = false;
let plannerRecipes = [];
let plannerSearchCurrentPage = 1;
let plannerEntries = new Map();
let plannerSuggestedDay = null;
let plannerSuggestedSlot = null;
let pendingAssignRecipeId = null;
let assignSelectedDay = 1;
let assignSelectedSlot = 'dinner';
// Onthoudt of het inplanvenster vanuit de random-recept-popup is geopend, zodat
// we daar na afloop naar terug kunnen keren.
let assignReturnToRandomModal = false;
let plannerMobileDayIndex = null;
let plannerUiBound = false;

function getMonday(date) {
  const d = new Date(date);
  const day = (d.getDay() + 6) % 7; // maandag = 0
  d.setDate(d.getDate() - day);
  d.setHours(0, 0, 0, 0);
  return d;
}

function toIsoDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isoPlusDays(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return toIsoDate(dt);
}

function formatWeekLabel(weekStartIso) {
  const start = new Date(`${weekStartIso}T00:00:00`);
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  const formatter = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'long' });
  return `Week van ${formatter.format(start)} t/m ${formatter.format(end)}`;
}

function formatShortWeekLabel(weekStartIso) {
  const start = new Date(`${weekStartIso}T00:00:00`);
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  const monthFmt = new Intl.DateTimeFormat('nl-NL', { month: 'short' });
  const yearFmt = new Intl.DateTimeFormat('nl-NL', { year: 'numeric' });
  const startMonth = monthFmt.format(start);
  const endMonth = monthFmt.format(end);
  const year = yearFmt.format(end);
  if (startMonth === endMonth) return `${startMonth} ${year}`;
  return `${startMonth}/${endMonth} ${year}`;
}

function formatDayNumber(weekStartIso, offset) {
  const dt = new Date(`${weekStartIso}T00:00:00`);
  dt.setDate(dt.getDate() + offset);
  return new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'short' }).format(dt);
}

function getPlannerDayIndexFromDate(date) {
  const safeDate = new Date(date);
  return Math.max(0, Math.min(plannerDays.length - 1, (safeDate.getDay() + 6) % 7));
}

function getPlannerDefaultMobileDayIndex(weekStartIso = plannerWeekStart) {
  if (!weekStartIso) return 0;
  const currentWeekStartIso = toIsoDate(getMonday(new Date()));
  if (weekStartIso === currentWeekStartIso) {
    return getPlannerDayIndexFromDate(new Date());
  }
  return 0;
}

function getPlannerInitialMobileDayIndex() {
  if (Number.isInteger(plannerMobileDayIndex) && plannerMobileDayIndex >= 0 && plannerMobileDayIndex < plannerDays.length) {
    return plannerMobileDayIndex;
  }
  const defaultIndex = getPlannerDefaultMobileDayIndex(plannerWeekStart);
  plannerMobileDayIndex = defaultIndex;
  return defaultIndex;
}

function plannerSlotKey(day, slot) {
  return `${day}-${slot}`;
}

function renderAssignCalendarPicker() {
  if (!assignCalendarPicker || !plannerWeekStart) return;
  const slots = [
    { key: 'breakfast', label: 'Ontbijt' },
    { key: 'lunch', label: 'Lunch' },
    { key: 'snack', label: 'Tussendoor' },
    { key: 'dinner', label: 'Avondeten' }
  ];

  let html = `
    <div class="assign-picker-weeknav">
      <button type="button" class="assign-week-btn" data-shift="-7" aria-label="Vorige week">
        <i class="fas fa-chevron-left"></i>
      </button>
      <p class="assign-week-label">${formatWeekLabel(plannerWeekStart)} <span>(${formatShortWeekLabel(plannerWeekStart)})</span></p>
      <button type="button" class="assign-week-btn" data-shift="7" aria-label="Volgende week">
        <i class="fas fa-chevron-right"></i>
      </button>
    </div>
    <div class="assign-picker-days-wrap">
      <button type="button" class="assign-days-scroll-btn prev" data-scroll="prev" aria-label="Scroll dagen naar links">
        <i class="fas fa-chevron-left"></i>
      </button>
      <div class="assign-picker-days">`;
  plannerDays.forEach((dayName, idx) => {
    const dayNumber = idx + 1;
    const activeClass = assignSelectedDay === dayNumber ? ' active' : '';
    html += `<button type="button" class="assign-day-btn${activeClass}" data-day="${dayNumber}">${dayName}<span>${formatDayNumber(plannerWeekStart, idx)}</span></button>`;
  });
  html += `</div>
      <button type="button" class="assign-days-scroll-btn next" data-scroll="next" aria-label="Scroll dagen naar rechts">
        <i class="fas fa-chevron-right"></i>
      </button>
    </div>
    <div class="assign-picker-slots">`;

  slots.forEach(slot => {
    const activeClass = assignSelectedSlot === slot.key ? ' active' : '';
    html += `<button type="button" class="assign-slot-btn${activeClass}" data-slot="${slot.key}">${slot.label}</button>`;
  });
  html += '</div>';
  assignCalendarPicker.innerHTML = html;

  assignCalendarPicker.querySelectorAll('.assign-day-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      assignSelectedDay = Number(btn.dataset.day);
      renderAssignCalendarPicker();
    });
  });
  assignCalendarPicker.querySelectorAll('.assign-slot-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      assignSelectedSlot = btn.dataset.slot;
      renderAssignCalendarPicker();
    });
  });

  assignCalendarPicker.querySelectorAll('.assign-week-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      plannerWeekStart = isoPlusDays(plannerWeekStart, Number(btn.dataset.shift || '0'));
      if (weekLabel) weekLabel.textContent = formatWeekLabel(plannerWeekStart);
      renderAssignCalendarPicker();
      await loadWeekMenu();
    });
  });

  const dayScroller = assignCalendarPicker.querySelector('.assign-picker-days');
  const dayWrap = assignCalendarPicker.querySelector('.assign-picker-days-wrap');
  const updateScrollerState = () => {
    if (!dayScroller || !dayWrap) return;
    const maxScrollLeft = Math.max(0, dayScroller.scrollWidth - dayScroller.clientWidth);
    dayWrap.classList.toggle('has-overflow', maxScrollLeft > 6);
    dayWrap.classList.toggle('at-start', dayScroller.scrollLeft <= 2);
    dayWrap.classList.toggle('at-end', dayScroller.scrollLeft >= maxScrollLeft - 2);
  };

  assignCalendarPicker.querySelectorAll('.assign-days-scroll-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!dayScroller) return;
      const dir = btn.dataset.scroll === 'prev' ? -1 : 1;
      dayScroller.scrollBy({ left: 240 * dir, behavior: 'smooth' });
    });
  });

  dayScroller?.addEventListener('scroll', updateScrollerState, { passive: true });
  requestAnimationFrame(updateScrollerState);
}

function openAssignModalForRecipe(recipeId, recipeTitle) {
  if (!ensureLoggedInOrNotify(weekmenuGrid || resultDiv)) return;
  bindWeekPlannerUi();
  if (!plannerWeekStart) plannerWeekStart = toIsoDate(getMonday(new Date()));
  pendingAssignRecipeId = Number(recipeId);
  // Komt de inplan-actie uit de random-recept-popup, dan verbergen we die popup
  // en zetten we het inplanvenster op dezelfde plek. Na het inplannen (of
  // annuleren) keren we terug naar de recept-popup.
  assignReturnToRandomModal = !!(randomRecipeModal && !randomRecipeModal.classList.contains('hidden'));
  if (assignReturnToRandomModal) {
    hideModal(randomRecipeModal);
    randomRecipeModal.setAttribute('aria-hidden', 'true');
  }
  if (assignModalRecipeTitle) assignModalRecipeTitle.textContent = recipeTitle || 'Recept';
  const fallbackDay = getPlannerInitialMobileDayIndex() + 1;
  assignSelectedDay = Number(plannerSuggestedDay || fallbackDay || 1);
  assignSelectedSlot = plannerSuggestedSlot || 'dinner';
  renderAssignCalendarPicker();
  assignModal?.classList.remove('hidden');
  assignModal?.setAttribute('aria-hidden', 'false');
}

function closeAssignModalPanel() {
  pendingAssignRecipeId = null;
  hideModal(assignModal);
  assignModal?.setAttribute('aria-hidden', 'true');
  // Terug naar de recept-popup als we daar vandaan kwamen.
  if (assignReturnToRandomModal) {
    assignReturnToRandomModal = false;
    if (randomRecipeModal) {
      randomRecipeModal.classList.remove('hidden');
      randomRecipeModal.setAttribute('aria-hidden', 'false');
    }
  }
}

async function loadPlannerRecipes() {
  if (!getValidToken()) {
    plannerRecipes = [];
    return;
  }
  const params = new URLSearchParams();
  appendActiveDatabaseParam(params);
  const res = await fetch(`${API_BASE}/api/recipes?${params.toString()}`, { headers: authHeaders() });
  const data = await res.json();
  plannerRecipes = Array.isArray(data) ? data : [];
}

async function loadWeekMenu() {
  if (!ensureLoggedInOrNotify(weekmenuGrid)) return;
  const params = new URLSearchParams({ weekStart: plannerWeekStart });
  appendActiveDatabaseParam(params);
  const res = await fetch(`${API_BASE}/api/meal-plan?${params.toString()}`, {
    headers: authHeaders()
  });
  const rows = await res.json();
  plannerEntries = new Map();
  (Array.isArray(rows) ? rows : []).forEach(row => {
    plannerEntries.set(plannerSlotKey(Number(row.day_of_week), row.meal_slot), row);
  });
  renderWeekMenuGrid();
}

function renderWeekMenuGrid() {
  if (!weekmenuGrid) return;
  const mobileViewport = isMobileViewport();
  const initialMobileDayIndex = getPlannerInitialMobileDayIndex();
  let html = `
    <div class="weekmenu-mobile-nav" aria-hidden="true">
      <button type="button" class="weekmenu-mobile-arrow prev" data-direction="prev" aria-label="Vorige dag">
        <i class="fas fa-chevron-left" aria-hidden="true"></i>
      </button>
      <span class="weekmenu-mobile-hint">Swipe door dagen</span>
      <button type="button" class="weekmenu-mobile-arrow next" data-direction="next" aria-label="Volgende dag">
        <i class="fas fa-chevron-right" aria-hidden="true"></i>
      </button>
    </div>
    <div class="weekmenu-calendar">
  `;

  const daySlots = [
    { key: 'breakfast', label: 'Ontbijt' },
    { key: 'lunch', label: 'Lunch' },
    { key: 'snack', label: 'Tussendoor' },
    { key: 'dinner', label: 'Avondeten' }
  ];

  for (let day = 1; day <= 7; day++) {
    const slotStates = daySlots.map(slot => ({
      ...slot,
      entry: plannerEntries.get(plannerSlotKey(day, slot.key))
    }));
    const hasPlannedSlots = slotStates.some(slot => !!slot.entry);
    const orderedSlots = mobileViewport && hasPlannedSlots
      ? [
          ...slotStates.filter(slot => !!slot.entry),
          ...slotStates.filter(slot => !slot.entry)
        ]
      : slotStates;

    const renderSlot = (slot, index) => {
      const slotKey = slot.key;
      const slotLabel = slot.label;
      const entry = slot.entry;
      if (entry) {
        const entryRecipeId = Number(entry.recipe_id || entry.id || 0) > 0 ? Number(entry.recipe_id || entry.id || 0) : '';
        const safeUrl = escapeAttr(encodeURIComponent(entry.url || ''));
        const safeHref = safeRecipeHref(entry.url);
        const safeTitle = escapeHtml(entry.title || 'Recept');
        const safeTitleAttr = escapeAttr(entry.title || 'Recept');
        const primaryFilledClass = mobileViewport && hasPlannedSlots && index === 0 ? ' weekmenu-slot-item-primary' : '';
        const titleMarkup = entry.url
          ? `<a href="${safeHref}" target="_blank" rel="noopener noreferrer" class="weekmenu-open-link" title="${safeTitleAttr}">
              <span class="weekmenu-open-link-title">${safeTitle}</span>
            </a>`
          : `<span class="weekmenu-open-link weekmenu-open-link--disabled" title="${safeTitleAttr}">
              <span class="weekmenu-open-link-title">${safeTitle}</span>
            </span>`;
        return `
          <div class="weekmenu-slot-item weekmenu-slot-item-filled${primaryFilledClass}">
            <div class="weekmenu-slot-head">
              <p class="weekmenu-slot-name">${slotLabel}</p>
              <button type="button" class="accent-btn weekmenu-clear-btn weekmenu-clear-icon-btn" data-day="${day}" data-slot="${slotKey}" aria-label="Verwijder recept uit ${slotLabel}">
                <i class="fas fa-times" aria-hidden="true"></i>
              </button>
            </div>
            <div class="weekmenu-slot-main">
              <div class="weekmenu-slot-thumb-wrap" data-url="${safeUrl}">
                <div class="weekmenu-slot-thumb-skeleton"></div>
              </div>
              ${titleMarkup}
            </div>
            <div class="weekmenu-cell-actions">
              <button
                type="button"
                class="weekmenu-preview-btn"
                data-recipe-id="${entryRecipeId}"
                data-recipe-url="${safeUrl}"
                data-recipe-title="${safeTitleAttr}"
                aria-label="Bekijk voorbeeld van ${safeTitleAttr}"
              >
                <i class="fas fa-eye" aria-hidden="true"></i>
              </button>
            </div>
          </div>`;
      }
      return `
        <div class="weekmenu-slot-item weekmenu-slot-item-empty">
          <div class="weekmenu-slot-empty-copy">
            <p class="weekmenu-slot-name">${slotLabel}</p>
          </div>
          <div class="weekmenu-cell-actions weekmenu-cell-actions-empty">
            <button type="button" class="weekmenu-add-btn" data-day="${day}" data-slot="${slotKey}" aria-label="Kies recept voor ${slotLabel}">
              <i class="fas fa-plus" aria-hidden="true"></i>
            </button>
          </div>
        </div>`;
    };

    const dayCardClasses = [
      'weekmenu-day-card',
      hasPlannedSlots ? 'weekmenu-day-card-has-planned' : '',
      plannerWeekStart === toIsoDate(getMonday(new Date())) && day - 1 === getPlannerDayIndexFromDate(new Date())
        ? 'weekmenu-day-card-current'
        : ''
    ].filter(Boolean).join(' ');

    html += `
      <article class="${dayCardClasses}" data-day-index="${day - 1}">
        <header class="weekmenu-day-header">
          <p class="weekmenu-day-name">${plannerDays[day - 1]}</p>
          <p class="weekmenu-day-date">${formatDayNumber(plannerWeekStart, day - 1)}</p>
        </header>
        <div class="weekmenu-day-body">
          ${orderedSlots.map((slot, index) => renderSlot(slot, index)).join('')}
        </div>
      </article>`;
  }

  html += `
    </div>
    <div class="weekmenu-mobile-dots" aria-hidden="true">
      ${plannerDays.map((_day, idx) => `<span class="weekmenu-mobile-dot${idx === initialMobileDayIndex ? ' active' : ''}" data-dot-index="${idx}"></span>`).join('')}
    </div>
  `;
  weekmenuGrid.innerHTML = html;
  hydrateWeekmenuImages();

  const calendar = weekmenuGrid.querySelector('.weekmenu-calendar');
  const cards = Array.from(weekmenuGrid.querySelectorAll('.weekmenu-day-card'));
  const dots = Array.from(weekmenuGrid.querySelectorAll('.weekmenu-mobile-dot'));
  const getCardWidth = () => cards[0]?.getBoundingClientRect().width || cards[0]?.offsetWidth || calendar?.clientWidth || 1;

  const updateMobileIndicators = () => {
    if (!calendar || cards.length === 0) return;
    const scrollLeft = calendar.scrollLeft;
    const cardWidth = getCardWidth();
    const rawIndex = Math.round(scrollLeft / cardWidth);
    const activeIndex = Math.max(0, Math.min(cards.length - 1, rawIndex));
    plannerMobileDayIndex = activeIndex;
    dots.forEach((dot, idx) => dot.classList.toggle('active', idx === activeIndex));
    const prevBtn = weekmenuGrid.querySelector('.weekmenu-mobile-arrow.prev');
    const nextBtn = weekmenuGrid.querySelector('.weekmenu-mobile-arrow.next');
    if (prevBtn) prevBtn.disabled = activeIndex <= 0;
    if (nextBtn) nextBtn.disabled = activeIndex >= cards.length - 1;
  };

  const jumpToCardIndex = (index, behavior = 'smooth') => {
    if (!calendar || cards.length === 0) return;
    const nextIndex = Math.max(0, Math.min(cards.length - 1, Number(index) || 0));
    const left = nextIndex * getCardWidth();
    plannerMobileDayIndex = nextIndex;
    if (behavior === 'auto') {
      calendar.scrollLeft = left;
      updateMobileIndicators();
      return;
    }
    calendar.scrollTo({ left, behavior });
  };

  const scrollToCard = direction => {
    if (!calendar || cards.length === 0) return;
    const currentIndex = Number.isInteger(plannerMobileDayIndex)
      ? plannerMobileDayIndex
      : Math.round(calendar.scrollLeft / getCardWidth());
    const nextIndex = direction === 'next'
      ? Math.min(cards.length - 1, currentIndex + 1)
      : Math.max(0, currentIndex - 1);
    jumpToCardIndex(nextIndex);
  };

  weekmenuGrid.querySelectorAll('.weekmenu-mobile-arrow').forEach(btn => {
    btn.addEventListener('click', () => scrollToCard(btn.dataset.direction || 'next'));
  });
  dots.forEach(dot => {
    dot.addEventListener('click', () => {
      const idx = Number(dot.dataset.dotIndex || '0');
      jumpToCardIndex(idx);
    });
  });
  calendar?.addEventListener('scroll', updateMobileIndicators, { passive: true });
  requestAnimationFrame(() => {
    jumpToCardIndex(initialMobileDayIndex, 'auto');
    updateMobileIndicators();
  });

  weekmenuGrid.querySelectorAll('.weekmenu-clear-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      await clearPlannerSlot(Number(btn.dataset.day), btn.dataset.slot);
    });
  });

  weekmenuGrid.querySelectorAll('.weekmenu-add-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      plannerSuggestedDay = Number(btn.dataset.day || '1');
      plannerSuggestedSlot = btn.dataset.slot || 'dinner';
      openWeekmenuSearchModal(plannerSuggestedDay, plannerSuggestedSlot);
    });
  });
}

const WEEKMENU_SLOT_LABELS = {
  breakfast: 'Ontbijt',
  lunch: 'Lunch',
  snack: 'Tussendoor',
  dinner: 'Avondeten'
};

function openWeekmenuSearchModal(day, slot) {
  if (!weekmenuSearchModal) return;
  const dayName = plannerDays[Number(day) - 1] || '';
  const slotLabel = WEEKMENU_SLOT_LABELS[slot] || '';
  if (weekmenuSearchModalSub) {
    weekmenuSearchModalSub.textContent = dayName && slotLabel ? `${dayName} · ${slotLabel}` : '';
  }
  plannerSearchCurrentPage = 1;
  if (weekmenuSearchInput) weekmenuSearchInput.value = '';
  renderPlannerSearchResults();
  weekmenuSearchModal.classList.remove('hidden');
  weekmenuSearchModal.setAttribute('aria-hidden', 'false');
  // Scroll de resultaten weer naar boven bij (her)openen.
  weekmenuSearchModal.querySelector('.modal-content')?.scrollTo({ top: 0 });
  requestAnimationFrame(() => weekmenuSearchInput?.focus({ preventScroll: true }));
}

function closeWeekmenuSearchModalPanel() {
  if (!weekmenuSearchModal) return;
  closeAllRecipeExportMenus();
  hideModal(weekmenuSearchModal);
  weekmenuSearchModal.setAttribute('aria-hidden', 'true');
}

function renderPlannerSearchResults() {
  if (!weekmenuSearchResults) return;
  const term = (weekmenuSearchInput?.value || '').trim().toLowerCase();
  const filtered = plannerRecipes
    .filter(r => (r.title || '').toLowerCase().includes(term));
  if (filtered.length === 0) {
    weekmenuSearchResults.innerHTML = '<p class="weekmenu-search-empty">Geen recepten gevonden.</p>';
    if (weekmenuSearchPagination) weekmenuSearchPagination.innerHTML = '';
    return;
  }

  const totalPages = Math.max(1, Math.ceil(filtered.length / WEEKMENU_SEARCH_PAGE_SIZE));
  if (plannerSearchCurrentPage > totalPages) plannerSearchCurrentPage = totalPages;
  if (plannerSearchCurrentPage < 1) plannerSearchCurrentPage = 1;
  const startIdx = (plannerSearchCurrentPage - 1) * WEEKMENU_SEARCH_PAGE_SIZE;
  const pageRecipes = filtered.slice(startIdx, startIdx + WEEKMENU_SEARCH_PAGE_SIZE);

  let html = '';
  pageRecipes.forEach(recipe => {
    const recipeId = Number(recipe.id) > 0 ? Number(recipe.id) : '';
    const safeUrl = encodeURIComponent(recipe.url || '');
    const safeTitle = escapeAttr(recipe.title || 'Recept');
    const displayTitle = escapeHtml(recipe.title || 'Recept');
    html += `
      <div class="weekmenu-search-item">
        <div class="weekmenu-search-main">
          <div class="weekmenu-search-thumb-wrap" data-url="${safeUrl}">
            <div class="weekmenu-search-thumb-skeleton"></div>
          </div>
          <button type="button" class="weekmenu-search-title weekmenu-preview-title" data-recipe-id="${recipe.id}">${displayTitle}</button>
        </div>
        <div class="weekmenu-search-actions">
          <button
            type="button"
            class="weekmenu-plan-btn weekmenu-assign-btn"
            data-recipe-id="${recipe.id}"
            data-recipe-title="${safeTitle}"
            title="Plan ${safeTitle} in je weekmenu"
          >
            <img src="icons/pakket-toevoegen.svg" alt="" class="weekmenu-plan-icon" />
            <span>Inplannen</span>
          </button>
        </div>
      </div>`;
  });
  weekmenuSearchResults.innerHTML = html;
  hydrateWeekmenuSearchImages();

  if (weekmenuSearchPagination) {
    if (totalPages <= 1) {
      weekmenuSearchPagination.innerHTML = '';
    } else {
      weekmenuSearchPagination.innerHTML = buildPaginationHtml(plannerSearchCurrentPage, totalPages);
    }
  }
}

function openWeekmenuPreviewModal(recipeId, fallbackRecipe = null) {
  const normalizedFallbackUrl = normalizeRecipeNoteUrl(fallbackRecipe?.url || '');
  const recipe = plannerRecipes.find(r =>
    Number(r.id) === Number(recipeId)
    || (normalizedFallbackUrl && normalizeRecipeNoteUrl(r.url || '') === normalizedFallbackUrl)
  ) || fallbackRecipe;
  if (!recipe || !weekmenuPreviewBody) return;
  const safeUrl = escapeAttr(encodeURIComponent(recipe.url || ''));
  const safeTitle = escapeAttr(recipe.title || 'Recept');
  const displayTitle = escapeHtml(recipe.title || 'Recept');
  const safeHref = safeRecipeHref(recipe.url);
  weekmenuPreviewBody.innerHTML = `
    <div class="recipe-cards-container search-results single-result weekmenu-preview-cards">
      <div class="recipe-card">
        <div class="result-image-cell" data-url="${safeUrl}" data-title="${safeTitle}">
          <div class="recipe-card-image-skeleton"></div>
        </div>
        <div class="recipe-card-content">
          <h3>${displayTitle}</h3>
          <p class="recipe-link">${isOwnRecipeUrl(recipe.url)
            ? `<a href="${safeHref}" class="ext-link own-recipe-link">Bekijk&nbsp;recept</a>`
            : `<a href="${safeHref}" target="_blank" rel="noopener noreferrer" class="ext-link">
            Bekijk&nbsp;recept&nbsp;<img src="icons/externe-link.svg" alt="" class="recipe-link-ext-icon" /></a>`}</p>
          <div class="recipe-meta-row">
            <span class="recipe-meta-pill"><strong>Tijd:</strong> ${escapeHtml(recipe.time_required || '-')}</span>
            <span class="recipe-meta-pill"><strong>Calorieën:</strong> ${recipe.calories == null || recipe.calories === '' ? '-' : `${escapeHtml(recipe.calories)} kcal`}</span>
          </div>
          <ul>
            <li><strong>Soort:</strong> ${escapeHtml(recipe.dish_type || '-')}</li>
            <li><strong>Menugang:</strong> ${escapeHtml(recipe.meal_category || '-')}</li>
            <li><strong>Doel gerecht:</strong> ${escapeHtml(recipe.meal_type || '-')}</li>
          </ul>
        </div>
      </div>
    </div>`;

  const imageCell = weekmenuPreviewBody.querySelector('.result-image-cell');
  fetchRecipeImage(recipe.url || '').then(imageUrl => setResultCardImage(imageCell, imageUrl, recipe.title || 'Recept'));
  weekmenuPreviewModal?.classList.remove('hidden');
  weekmenuPreviewModal?.setAttribute('aria-hidden', 'false');
}

async function assignRecipeToPlanner(recipeId, dayOfWeek, slot) {
  if (!ensureLoggedInOrNotify(weekmenuGrid)) return;
  const res = await fetch(`${API_BASE}/api/meal-plan`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(withActiveDatabaseBody({
      week_start: plannerWeekStart,
      day_of_week: dayOfWeek,
      meal_slot: slot,
      recipe_id: recipeId
    }))
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    showRecipeAddedToast(data.error || 'Opslaan in weekmenu mislukt.', 'error');
    return false;
  }
  await loadWeekMenu();
  return true;
}

async function importRecipeBetweenDatabases(recipeId, targetDbOwnerId, successMessage) {
  if (!ensureLoggedInOrNotify(resultDiv)) return;
  const sourceOwnerId = getActiveDatabaseOwnerId();
  if (!sourceOwnerId || !targetDbOwnerId) return;

  const res = await fetch(`${API_BASE}/api/recipes/${recipeId}/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({
      dbOwnerId: sourceOwnerId,
      targetDbOwnerId
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    showRecipeAddedToast(data.error || 'Importeren mislukt.', 'error');
    return;
  }
  showRecipeAddedToast(successMessage);
}

async function handleImportRecipe(recipeId, importMode) {
  const activeOwnerId = getActiveDatabaseOwnerId();
  const personalDb = accessibleDatabases.find(db => !!db.is_personal);
  if (!activeOwnerId || !personalDb) return;

  if (importMode === 'to-own') {
    if (!isSharedDatabaseActive()) return;
    await importRecipeBetweenDatabases(recipeId, Number(personalDb.owner_user_id), 'Recept geïmporteerd naar je eigen kookboek.');
    return;
  }

  if (importMode === 'to-shared') {
    const sharedTargets = getSharedDatabaseTargets();
    if (!sharedTargets.length) {
      showRecipeAddedToast('Je hebt nog geen gedeelde kookboeken om naartoe te importeren.', 'error');
      return;
    }

    let targetOwnerId = null;
    if (sharedTargets.length === 1) {
      targetOwnerId = Number(sharedTargets[0].owner_user_id);
    } else {
      targetOwnerId = await openChoiceModal({
        title: 'Importeren naar gedeeld kookboek',
        message: 'Kies het gedeelde kookboek waar je dit recept naartoe wilt importeren.',
        choices: [
          ...sharedTargets.map(db => ({
            label: db.owner_email,
            value: Number(db.owner_user_id),
            variant: 'green'
          })),
          { label: 'Annuleer', value: null, variant: 'ghost' }
        ]
      });
    }

    if (!targetOwnerId) return;
    await importRecipeBetweenDatabases(recipeId, targetOwnerId, 'Recept geïmporteerd naar het gedeelde kookboek.');
  }
}

async function clearPlannerSlot(dayOfWeek, slot) {
  if (!ensureLoggedInOrNotify(weekmenuGrid)) return;
  const res = await fetch(`${API_BASE}/api/meal-plan`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(withActiveDatabaseBody({
      week_start: plannerWeekStart,
      day_of_week: dayOfWeek,
      meal_slot: slot
    }))
  });
  if (!res.ok) {
    showRecipeAddedToast('Verwijderen uit weekmenu mislukt.', 'error');
    return;
  }
  await loadWeekMenu();
}

function closeWeekmenuPreviewPanel() {
  hideModal(weekmenuPreviewModal);
  weekmenuPreviewModal?.setAttribute('aria-hidden', 'true');
}

function bindWeekPlannerUi() {
  if (plannerUiBound) return;
  plannerUiBound = true;

  weekmenuSearchInput?.addEventListener('input', () => {
    plannerSearchCurrentPage = 1;
    renderPlannerSearchResults();
  });
  weekmenuSearchResults?.addEventListener('click', async e => {
    const noteBtn = e.target.closest('[data-recipe-note-btn]');
    if (noteBtn) {
      const recipeUrl = decodeURIComponent(noteBtn.dataset.recipeUrl || '');
      await ensureRecipeNotesLoaded();
      openRecipeNoteModal(noteBtn.dataset.recipeId || '', recipeUrl, noteBtn.dataset.recipeTitle || 'Recept');
      return;
    }

    const exportToggle = e.target.closest('[data-export-toggle]');
    if (exportToggle) {
      const wrapper = exportToggle.closest('.recipe-export-menu');
      const menu = wrapper?.querySelector('[data-export-menu]');
      if (!menu) return;
      const willOpen = menu.classList.contains('hidden');
      closeAllRecipeExportMenus(willOpen ? menu : null);
      return;
    }

    const listBtn = e.target.closest('.shopping-list-option');
    if (listBtn) {
      const recipeUrl = decodeURIComponent(listBtn.dataset.recipeUrl || '');
      closeAllRecipeExportMenus();
      openIngredientPickerForRecipe(recipeUrl, listBtn.dataset.recipeTitle || 'Recept');
      return;
    }

    const notesBtn = e.target.closest('.notes-export-option');
    if (notesBtn) {
      const recipeUrl = decodeURIComponent(notesBtn.dataset.recipeUrl || '');
      closeAllRecipeExportMenus();
      openNotesExport(recipeUrl, notesBtn.dataset.recipeTitle || 'Recept');
      return;
    }

    const importBtn = e.target.closest('.weekmenu-import-btn');
    if (importBtn) {
      closeAllRecipeExportMenus();
      handleImportRecipe(importBtn.dataset.recipeId, importBtn.dataset.importMode || '');
      return;
    }
    const btn = e.target.closest('.weekmenu-assign-btn');
    if (btn) {
      if (btn.disabled) return;
      closeAllRecipeExportMenus();
      const day = Number(plannerSuggestedDay);
      const slot = plannerSuggestedSlot;
      // Via het plusje in de planner heb je dag en moment al gekozen; dan
      // nog eens vragen is dubbelop. Meteen inplannen en de zoek-popup dicht.
      if (day && slot) {
        btn.disabled = true;
        const gelukt = await assignRecipeToPlanner(Number(btn.dataset.recipeId), day, slot);
        btn.disabled = false;
        // Mislukt? Dan blijft de popup open, zodat je het meteen opnieuw kunt proberen.
        if (gelukt !== false) closeWeekmenuSearchModalPanel();
        return;
      }
      // Sluit de zoek-popup zodat het inplanvenster op de kalender terugvalt.
      closeWeekmenuSearchModalPanel();
      openAssignModalForRecipe(btn.dataset.recipeId, btn.dataset.recipeTitle);
      return;
    }
    const previewBtn = e.target.closest('.weekmenu-preview-title');
    if (previewBtn) openWeekmenuPreviewModal(previewBtn.dataset.recipeId);
  });
  weekmenuSearchPagination?.addEventListener('click', e => {
    const btn = e.target.closest('.overview-page-btn[data-page]');
    if (!btn) return;
    plannerSearchCurrentPage = Number(btn.dataset.page);
    renderPlannerSearchResults();
    weekmenuSearchModal?.querySelector('.modal-content')?.scrollTo({ top: 0, behavior: 'smooth' });
  });
  weekPrevBtn?.addEventListener('click', async () => {
    plannerWeekStart = isoPlusDays(plannerWeekStart, -7);
    plannerMobileDayIndex = null;
    if (weekLabel) weekLabel.textContent = formatWeekLabel(plannerWeekStart);
    await loadWeekMenu();
  });
  weekNextBtn?.addEventListener('click', async () => {
    plannerWeekStart = isoPlusDays(plannerWeekStart, 7);
    plannerMobileDayIndex = null;
    if (weekLabel) weekLabel.textContent = formatWeekLabel(plannerWeekStart);
    await loadWeekMenu();
  });

  closeWeekmenuSearchModalBtn?.addEventListener('click', closeWeekmenuSearchModalPanel);
  weekmenuSearchModal?.addEventListener('click', e => {
    if (e.target === weekmenuSearchModal) closeWeekmenuSearchModalPanel();
  });
  closeAssignModal?.addEventListener('click', closeAssignModalPanel);
  assignModal?.addEventListener('click', e => {
    if (e.target === assignModal) closeAssignModalPanel();
  });
  closeWeekmenuPreviewModal?.addEventListener('click', closeWeekmenuPreviewPanel);
  weekmenuPreviewModal?.addEventListener('click', e => {
    if (e.target === weekmenuPreviewModal) closeWeekmenuPreviewPanel();
  });
  assignModalSaveBtn?.addEventListener('click', async () => {
    if (!pendingAssignRecipeId) return;
    await assignRecipeToPlanner(pendingAssignRecipeId, assignSelectedDay, assignSelectedSlot);
    closeAssignModalPanel();
  });

  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (assignModal && !assignModal.classList.contains('hidden')) {
      closeAssignModalPanel();
    } else if (weekmenuSearchModal && !weekmenuSearchModal.classList.contains('hidden')) {
      closeWeekmenuSearchModalPanel();
    }
    if (weekmenuPreviewModal && !weekmenuPreviewModal.classList.contains('hidden')) {
      closeWeekmenuPreviewPanel();
    }
  });
}

async function initWeekPlanner() {
  bindWeekPlannerUi();
  if (!plannerWeekStart) plannerWeekStart = toIsoDate(getMonday(new Date()));
  // Reset naar vandaag als de huidige week wordt geladen
  if (plannerWeekStart === toIsoDate(getMonday(new Date()))) plannerMobileDayIndex = null;
  if (weekLabel) weekLabel.textContent = formatWeekLabel(plannerWeekStart);

  try {
    await ensureRecipeNotesLoaded();
    await loadPlannerRecipes();
    renderPlannerSearchResults();
    await loadWeekMenu();
  } catch (err) {
    console.error(err);
    if (weekmenuGrid) weekmenuGrid.innerHTML = '<p>Kon weekmenu niet laden.</p>';
  }

  if (plannerInitialized) return;
  plannerInitialized = true;
}

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  if (installAppBtn) installAppBtn.style.display = 'inline-flex';
  if (installAppText) installAppText.style.display = 'inline-flex';
});

if (installAppBtn) {
  installAppBtn.addEventListener('click', async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      return;
    }

    const isIos = /iphone|ipad|ipod/i.test(window.navigator.userAgent);
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;

    if (isIos && !isStandalone) {
      openChoiceModal({
        title: 'Toevoegen aan beginscherm',
        message: 'Tik op de deelknop in Safari en kies "Zet op beginscherm".',
        choices: [{ label: 'Oké', value: true, variant: 'green' }]
      });
      return;
    }

    showRecipeAddedToast('Installeren is nu niet beschikbaar op dit apparaat of in deze browser.', 'error');
  });
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

/* ========= NIEUW RECEPT TOEVOEGEN (TAB 2) ========= */
const addRecipeForm = document.getElementById('addRecipeForm');
const addMessageDiv = document.getElementById('addMessage');
const recipeAddedToast = document.getElementById('recipeAddedToast');
const recipeAddedToastText = document.getElementById('recipeAddedToastText');
const fetchInfoBtn  = document.getElementById('fetchInfoBtn');
const homeLogo      = document.getElementById('homeLogo');
let recipeToastTimer = null;

function showRecipeAddedToast(message, type = 'success') {
  if (!recipeAddedToast || !recipeAddedToastText) return;

  if (recipeToastTimer) {
    clearTimeout(recipeToastTimer);
    recipeToastTimer = null;
  }

  const isError = type === 'error';
  recipeAddedToast.classList.toggle('is-error', isError);
  const iconEl = recipeAddedToast.querySelector('.recipe-toast-icon i');
  if (iconEl) iconEl.className = isError ? 'fas fa-exclamation-triangle' : 'fas fa-check';

  recipeAddedToastText.textContent = message;
  // 'show' kan al op het element staan (twee recepten kort na elkaar
  // toegevoegd) — de klasse opnieuw toevoegen herstart dan de CSS-animatie
  // niet. Eerst verwijderen en een reflow forceren laat 'm wel opnieuw spelen.
  recipeAddedToast.classList.remove('show', 'hide', 'to-preview');
  void recipeAddedToast.offsetWidth;
  recipeAddedToast.classList.add('show');

  // Foutmeldingen blijven langer staan zodat je ze zeker kunt lezen.
  recipeToastTimer = setTimeout(() => {
    recipeAddedToast.classList.remove('show');
    recipeAddedToast.classList.add('hide');
  }, isError ? 4800 : 2200);
}

// Laat het groene vinkje eerst even zien en glijd dan soepel door naar de
// recept-popup (dezelfde als bij een random recept), zodat je het zojuist
// toegevoegde recept meteen kunt inplannen of exporteren.
function transitionFromToastToRecipePreview(recipe) {
  setTimeout(() => {
    if (recipeToastTimer) {
      clearTimeout(recipeToastTimer);
      recipeToastTimer = null;
    }
    // Eén doorlopende beweging: het vinkje zakt omlaag en groeit, terwijl de
    // popup vanuit datzelfde punt naar beneden openvouwt en op zijn plek
    // landt. Dezelfde easing/timing zorgt dat het als één animatie oogt.
    if (recipeAddedToast) {
      recipeAddedToast.classList.remove('show', 'hide');
      recipeAddedToast.classList.add('to-preview');
      setTimeout(() => recipeAddedToast.classList.remove('to-preview'), 360);
    }
    if (randomRecipeModal) randomRecipeModal.classList.add('from-add');
    showRandomResult(recipe);
    // 'from-add' wordt weer verwijderd zodra de popup sluit, zodat een gewone
    // random-keuze daarna weer de normale pop-in gebruikt.
  }, 950);
}

// Generieke, in-stijl dialoog ter vervanging van alert()/confirm()/prompt().
// Geeft een Promise terug die resolvet met de gekozen waarde (of null bij
// annuleren/sluiten).
let appDialogTitleSeq = 0;

function openChoiceModal({ title = '', message = '', choices = [] }) {
  return new Promise(resolve => {
    const previouslyFocused = document.activeElement;
    const overlay = document.createElement('div');
    overlay.className = 'modal app-dialog';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');

    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKey);
      // Zelfde uitgangsanimatie als de andere modals: eerst 'closing' laten
      // spelen (styles.css), dan pas uit de DOM.
      overlay.classList.add('closing');
      setTimeout(() => {
        overlay.remove();
        // Focus terug naar het element dat de dialoog opende.
        if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
          previouslyFocused.focus();
        }
        resolve(value);
      }, MODAL_CLOSE_ANIMATION_MS);
    };

    const getFocusable = () => Array.from(
      overlay.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
    ).filter(el => !el.disabled && el.offsetParent !== null);

    const onKey = e => {
      if (e.key === 'Escape') { finish(null); return; }
      // Focus-trap: houd Tab binnen de dialoog.
      if (e.key === 'Tab') {
        const focusable = getFocusable();
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    const content = document.createElement('div');
    content.className = 'modal-content app-dialog-content';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'modal-close';
    closeBtn.setAttribute('aria-label', 'Sluiten');
    closeBtn.innerHTML = '<i class="fas fa-times"></i>';
    closeBtn.addEventListener('click', () => finish(null));
    content.appendChild(closeBtn);

    if (title) {
      const titleId = `app-dialog-title-${++appDialogTitleSeq}`;
      const h = document.createElement('h3');
      h.className = 'assign-modal-title';
      h.id = titleId;
      h.textContent = title;
      content.appendChild(h);
      overlay.setAttribute('aria-labelledby', titleId);
    }
    if (message) {
      const p = document.createElement('p');
      p.className = 'assign-modal-sub';
      p.textContent = message;
      content.appendChild(p);
    }

    const actions = document.createElement('div');
    actions.className = 'app-dialog-actions';
    if (choices.length > 2) actions.classList.add('app-dialog-actions--list');
    choices.forEach(choice => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = choice.variant === 'accent' ? 'accent-btn'
        : choice.variant === 'danger' ? 'danger-btn'
        : choice.variant === 'ghost' ? 'ghost-btn'
        : 'green-btn';
      btn.textContent = choice.label;
      btn.addEventListener('click', () => finish(choice.value));
      actions.appendChild(btn);
    });
    content.appendChild(actions);

    overlay.appendChild(content);
    overlay.addEventListener('click', e => { if (e.target === overlay) finish(null); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);

    actions.querySelector('.green-btn, .accent-btn, .danger-btn')?.focus?.();
  });
}

// Ja/nee-bevestiging. Resolvet true bij bevestigen, anders false.
async function openConfirmModal({ title, message = '', confirmLabel = 'Bevestigen', cancelLabel = 'Annuleer', danger = false }) {
  const result = await openChoiceModal({
    title,
    message,
    choices: [
      { label: cancelLabel, value: false, variant: 'ghost' },
      { label: confirmLabel, value: true, variant: danger ? 'danger' : 'green' }
    ]
  });
  return result === true;
}

/* ---- Toevoegen zonder account ----
   Een bezoeker die een link plakt, krijgt een dialoog in plaats van een melding
   onderaan het formulier (die zie je op een telefoon niet). De geplakte links
   bewaren we in de browser: registreren via e-mail gaat via een
   bevestigingslink, en dan kom je terug op een verse pagina. */
const PENDING_RECIPE_DRAFT_KEY = 'pendingRecipeDraft';
const PENDING_RECIPE_DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function savePendingRecipeDraft() {
  const url = document.getElementById('url')?.value.trim() || '';
  const bulk = document.getElementById('bulkUrls')?.value.trim() || '';
  if (!url && !bulk) return false;
  try {
    localStorage.setItem(PENDING_RECIPE_DRAFT_KEY, JSON.stringify({
      url,
      bulk,
      bulkMode: linkBulkMode,
      savedAt: Date.now()
    }));
    return true;
  } catch (_err) {
    return false;
  }
}

// Na het inloggen: de geplakte links terugzetten en verdergaan waar je was.
function restorePendingRecipeDraft() {
  let draft = null;
  try {
    draft = JSON.parse(localStorage.getItem(PENDING_RECIPE_DRAFT_KEY) || 'null');
    localStorage.removeItem(PENDING_RECIPE_DRAFT_KEY);
  } catch (_err) {
    return;
  }
  if (!draft || Date.now() - Number(draft.savedAt || 0) > PENDING_RECIPE_DRAFT_MAX_AGE_MS) return;

  const urlInput = document.getElementById('url');
  const bulkUrls = document.getElementById('bulkUrls');
  if (urlInput && draft.url && !urlInput.value.trim()) urlInput.value = draft.url;
  if (bulkUrls && draft.bulk && !bulkUrls.value.trim()) {
    bulkUrls.value = draft.bulk;
    bulkUrls.dispatchEvent(new Event('input'));
  }
  setLinkBulkMode(!!draft.bulkMode);
  activateTab('#voegReceptToe');

  // Eén link: meteen de informatie ophalen, dat was de volgende stap al.
  if (!draft.bulkMode && draft.url) fetchInfoBtn?.click();
  else showRecipeAddedToast('Je links staan nog voor je klaar.');
}

async function ensureLoggedInForAdding() {
  if (getValidToken()) return true;

  if (sessionExpiredThisVisit) {
    ensureLoggedInOrNotify(addMessageDiv);
    return false;
  }

  const draftSaved = savePendingRecipeDraft();
  const choice = await openChoiceModal({
    title: 'Maak een gratis account aan',
    message: 'Dan bewaren we je recepten in je eigen kookboek.'
      + (draftSaved ? ' Wat je hebt geplakt, staat daarna nog voor je klaar.' : ''),
    choices: [
      { label: 'Ik heb al een account', value: 'login', variant: 'ghost' },
      { label: 'Gratis account', value: 'register', variant: 'green' }
    ]
  });
  if (choice === 'register') openAuthModalAt(registerPane);
  else if (choice === 'login') openAuthModalAt(loginPane);
  return false;
}

const fieldNameToId = {
  'Titel': 'title',
  'Soort gerecht': 'dishTypeNew',
  'Menugang': 'mealCategoryNew',
  'Doel gerecht': 'mealTypeNew',
  'Tijd': 'timeRequiredNew',
  'Calorieën': 'caloriesNew'
};

function isFilled(input) {
  if (!input) return false;
  if (input.tagName === 'SELECT') {
    if (input.multiple) return Array.from(input.selectedOptions).length > 0;
    return input.value !== 'maak een keuze';
  }
  return input.value.trim() !== '';
}

function clearMissingState() {
  document.querySelectorAll('.field-missing').forEach(el => el.classList.remove('field-missing'));
  document.querySelectorAll('.field-error-text').forEach(el => el.remove());
}

function setMissingState(input, message) {
  if (!input) return;
  input.classList.add('field-missing');
  if (input.tagName === 'SELECT' && input._multiSelectApi) {
    input.nextElementSibling?.classList.add('field-missing');
  }
  const fieldWrap = input.closest('.add-recipe-field') || input.parentElement;
  if (!fieldWrap) return;
  const text = document.createElement('p');
  text.className = 'field-error-text';
  text.textContent = message;
  fieldWrap.appendChild(text);
}

Object.values(fieldNameToId).concat('url').forEach(id => {
  const input = document.getElementById(id);
  if (!input) return;
  const eventName = input.tagName === 'SELECT' ? 'change' : 'input';
  input.addEventListener(eventName, () => {
    input.classList.remove('field-missing');
    if (input.tagName === 'SELECT' && input._multiSelectApi) {
      input.nextElementSibling?.classList.remove('field-missing');
    }
    const fieldWrap = input.closest('.add-recipe-field') || input.parentElement;
    const err = fieldWrap ? fieldWrap.querySelector('.field-error-text') : null;
    if (err && isFilled(input)) err.remove();
  });
});

// Kijkt of deze link al in de actieve database staat. Lukt dat niet, dan gaan
// we uit van niet: dubbel toevoegen is minder erg dan niet kunnen toevoegen.
async function isRecipeUrlInDatabase(url) {
  try {
    return (await fetchExistingRecipeUrlKeys()).has(recipeUrlKey(url));
  } catch (_err) {
    return false;
  }
}

function setUrlDuplicateNote(show) {
  const note = document.getElementById('urlDuplicateNote');
  if (note) note.hidden = !show;
}

document.getElementById('url')?.addEventListener('input', () => setUrlDuplicateNote(false));

// Plakken is de bedoeling: dan meteen ophalen in plaats van eerst nog op de
// knop te laten drukken. Zitten er meerdere links in het geplakte, dan zet
// de schakelaar zich om naar 'Meerdere links tegelijk'.
document.getElementById('url')?.addEventListener('paste', e => {
  const pasted = e.clipboardData?.getData('text') || '';
  const links = extractRecipeLinks(pasted);
  if (links.length > 1) {
    e.preventDefault();
    const bulkUrls = document.getElementById('bulkUrls');
    if (bulkUrls) {
      bulkUrls.value = pasted.trim();
      bulkUrls.dispatchEvent(new Event('input'));
    }
    setLinkBulkMode(true);
    return;
  }
  // Bezoekers zonder account niet bij het plakken al een dialoog geven; die
  // komt pas als ze zelf op de knop drukken.
  if (links.length === 1 && getValidToken()) {
    setTimeout(() => fetchInfoBtn?.click(), 0);
  }
});

if (fetchInfoBtn) {
  fetchInfoBtn.addEventListener('click', async () => {
    if (!(await ensureLoggedInForAdding())) return;
    const urlInput = document.getElementById('url');
    const urlValue = urlInput.value.trim();
    clearMissingState();
    if (!urlValue) {
      setMissingState(urlInput, 'Plak eerst een link.');
      addMessageDiv.innerHTML = '';
      return;
    }

    fetchInfoBtn.disabled = true;
    const originalText = fetchInfoBtn.textContent;
    fetchInfoBtn.textContent = 'Bezig...';
    addMessageDiv.innerHTML = '';

    // Los van het ophalen, zodat het ophalen er niet op hoeft te wachten.
    isRecipeUrlInDatabase(urlValue).then(exists => {
      if (urlInput.value.trim() === urlValue) setUrlDuplicateNote(exists);
    });

    try {
      const res = await fetch(`${API_BASE}/api/recipe-info?url=${encodeURIComponent(urlValue)}`, {
        headers: authHeaders()
      });
      const data = await res.json();

      if (data.error) {
        // Bij een geblokkeerde site geeft de server wel een titel uit de link mee.
        const blockedTitleInput = document.getElementById('title');
        if (data.title && blockedTitleInput && !blockedTitleInput.value.trim()) {
          blockedTitleInput.value = data.title;
        }
        addMessageDiv.innerHTML = `<p style="color:red;">${escapeHtml(data.error)}</p>`;
        return;
      }

      const titleInput = document.getElementById('title');
      if (!titleInput.value.trim() && data.title) titleInput.value = data.title;

      const dishTypeNew = document.getElementById('dishTypeNew');
      if (getSelectedValues(dishTypeNew).length === 0 && data.dish_type) {
        setMultiSelectValues('dishTypeNew', [data.dish_type]);
      }

      const mealCategoryNew = document.getElementById('mealCategoryNew');
      if (getSelectedValues(mealCategoryNew).length === 0 && data.meal_category) {
        setMultiSelectValues('mealCategoryNew', [data.meal_category]);
      }

      const mealTypeNew = document.getElementById('mealTypeNew');
      if (getSelectedValues(mealTypeNew).length === 0 && data.meal_type) {
        setMultiSelectValues('mealTypeNew', [data.meal_type]);
      }

      const timeRequiredNew = document.getElementById('timeRequiredNew');
      if (getSelectedValues(timeRequiredNew).length === 0 && data.time_required) {
        setMultiSelectValues('timeRequiredNew', [data.time_required]);
      }

      const caloriesNew = document.getElementById('caloriesNew');
      if (!caloriesNew.value.trim() && data.calories != null) caloriesNew.value = data.calories;

      // Een pin verwijst door naar de site waar het recept echt staat. Even
      // zeggen welke dat was, anders lijkt de ingevulde titel uit de lucht
      // te komen vallen.
      let bronNotitie = '';
      if (data.source_url) {
        let domein = data.source_url;
        try {
          domein = new URL(data.source_url).hostname.replace(/^www\./, '');
        } catch (_err) {
          /* laat de hele url staan */
        }
        bronNotitie = `<p style="color:#4b5650;font-size:13px;">Recept gelezen van ${domein}.</p>`;
      }

      if (data.missing && data.missing.length) {
        data.missing.forEach(fieldName => {
          const fieldId = fieldNameToId[fieldName];
          if (!fieldId) return;
          const input = document.getElementById(fieldId);
          if (!isFilled(input)) {
            setMissingState(input, 'Niet gevonden, vul zelf in.');
          }
        });
        addMessageDiv.innerHTML = bronNotitie;
      } else {
        addMessageDiv.innerHTML = `<p style="color:green;">Ingevuld.</p>${bronNotitie}`;
      }
    } catch (err) {
      console.error(err);
      addMessageDiv.innerHTML = `<p style="color:red;">Ophalen lukte niet. Probeer het later opnieuw.</p>`;
    } finally {
      fetchInfoBtn.disabled = false;
      fetchInfoBtn.textContent = originalText;
    }
  });
}

if (homeLogo) {
  homeLogo.addEventListener('click', () => {
    const chooseTab = document.querySelector('.nav-tabs a[href="#kiesRecept"]');
    if (chooseTab) chooseTab.click();
  });
}

addRecipeForm.addEventListener('submit', async e => {
  e.preventDefault();
  if (!(await ensureLoggedInForAdding())) return;
  const submittedUrl = document.getElementById('url').value.trim();
  if (submittedUrl && await isRecipeUrlInDatabase(submittedUrl)) {
    const addAnyway = await openConfirmModal({
      title: 'Dit recept staat al in je kookboek',
      message: 'Wil je het toch nog een keer toevoegen?',
      confirmLabel: 'Toch toevoegen',
      cancelLabel: 'Annuleer'
    });
    if (!addAnyway) return;
  }
  const cal = document.getElementById('caloriesNew').value.trim();
  const recipeNoteNew = document.getElementById('recipeNoteNew');
  const noteText = recipeNoteNew?.value.trim() || '';
  const bodyData = {
    title:         document.getElementById('title').value,
    url:           document.getElementById('url').value,
    dish_type:     getSelectedValues(document.getElementById('dishTypeNew')),
    meal_category: getSelectedValues(document.getElementById('mealCategoryNew')),
    meal_type:     getSelectedValues(document.getElementById('mealTypeNew')),
    time_required: getSelectedValues(document.getElementById('timeRequiredNew')),
    calories:      cal ? parseInt(cal, 10) : null
  };

  try {
    const res = await fetch(`${API_BASE}/api/recipes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(withActiveDatabaseBody(bodyData))
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || d.error) {
      addMessageDiv.innerHTML = `<p style="color:red;">${d.error || 'Er ging iets mis bij het opslaan van het recept.'}</p>`;
      return;
    }

    // Een link maakt de server waar mogelijk om tot een eigen recept (met
    // ingrediënten, stappen en foto); dan heeft het recept een eigen adres.
    const savedUrl = d.url || bodyData.url;
    let toastMessage = d.own ? 'Recept overgenomen in je kookboek!' : 'Recept toegevoegd!';
    let inlineMessage = '';
    if (noteText && d.id) {
      try {
        await saveRecipeNote(d.id, savedUrl, noteText);
        toastMessage = 'Recept en notitie toegevoegd!';
      } catch (noteErr) {
        console.error(noteErr);
        inlineMessage = '<p style="color:#8a6d3b;">Recept toegevoegd, maar de notitie kon niet meteen worden opgeslagen. Je kunt die later alsnog toevoegen.</p>';
      }
    }

    const joinField = val => Array.isArray(val) ? val.filter(Boolean).join(', ') : (val || '');
    const addedRecipe = {
      id: d.id || '',
      title: bodyData.title || 'Recept',
      url: savedUrl || '',
      dish_type: joinField(bodyData.dish_type),
      meal_category: joinField(bodyData.meal_category),
      meal_type: joinField(bodyData.meal_type),
      time_required: joinField(bodyData.time_required),
      calories: bodyData.calories
    };

    addMessageDiv.innerHTML = inlineMessage;
    showRecipeAddedToast(toastMessage);
    addRecipeForm.reset();
    setUrlDuplicateNote(false);
    ['dishTypeNew', 'mealCategoryNew', 'mealTypeNew', 'timeRequiredNew']
      .forEach(id => document.getElementById(id)?._multiSelectApi?.clear());

    // Houd de zojuist toegevoegde recepten in sync, en glijd na het groene
    // vinkje soepel door naar de recept-popup zodat je meteen kunt inplannen
    // of exporteren.
    fetchAllRecipes();
    if (addedRecipe.id && addedRecipe.url) {
      transitionFromToastToRecipePreview(addedRecipe);
    }
  } catch (err) {
    console.error(err);
    addMessageDiv.innerHTML = '<p style="color:red;">Server niet bereikbaar.</p>';
  }
});

/* ========= EIGEN RECEPT TOEVOEGEN ========= */
const ownRecipeForm = document.getElementById('ownRecipeForm');
const modeLinkBtn = document.getElementById('modeLinkBtn');
const modeOwnBtn = document.getElementById('modeOwnBtn');
const ownPhotoInput = document.getElementById('ownPhotoInput');
const ownPhotoPreview = document.getElementById('ownPhotoPreview');
const ownPhotoRemoveBtn = document.getElementById('ownPhotoRemoveBtn');
const ownPhotoChooseBtn = document.getElementById('ownPhotoChooseBtn');

// Het bestandsveld zelf is verborgen; deze knop opent de bestandskiezer. Een
// tweede <label for> op hetzelfde veld zou de naam voor schermlezers vertroebelen.
ownPhotoChooseBtn?.addEventListener('click', () => ownPhotoInput?.click());

// De verkleinde foto als data-URL; pas bij opslaan gaat hij mee naar de server.
let ownRecipePhotoData = null;

const OWN_PHOTO_MAX_EDGE = 1400;
const OWN_PHOTO_QUALITY = 0.82;

const addRecipeModeSwitch = document.querySelector('.add-recipe-mode-switch');
const bulkRecipeForm = document.getElementById('bulkRecipeForm');
const bulkToggles = Array.from(document.querySelectorAll('[data-bulk-toggle]'));
// Binnen 'Ik heb een link': één link (addRecipeForm) of meerdere (bulkRecipeForm).
let linkBulkMode = false;

function setAddRecipeMode(mode) {
  const own = mode === 'own';
  addRecipeForm.hidden = own || linkBulkMode;
  if (bulkRecipeForm) bulkRecipeForm.hidden = own || !linkBulkMode;
  if (ownRecipeForm) ownRecipeForm.hidden = !own;
  modeLinkBtn?.classList.toggle('active', !own);
  modeOwnBtn?.classList.toggle('active', own);
  modeLinkBtn?.setAttribute('aria-pressed', String(!own));
  modeOwnBtn?.setAttribute('aria-pressed', String(own));
  // Stuurt het witte blokje van de schuif naar de gekozen kant.
  if (addRecipeModeSwitch) addRecipeModeSwitch.dataset.activeMode = own ? 'own' : 'link';
  if (addMessageDiv) addMessageDiv.innerHTML = '';
}

modeLinkBtn?.addEventListener('click', () => setAddRecipeMode('link'));
modeOwnBtn?.addEventListener('click', () => setAddRecipeMode('own'));

// Beide formulieren hebben de schakelaar op dezelfde plek in stap 1, dus
// omzetten voelt als één veld dat groter wordt, niet als een ander scherm.
// Wat je al had geplakt, gaat mee naar de andere kant.
function setLinkBulkMode(on, sourceToggle) {
  const changed = linkBulkMode !== on;
  linkBulkMode = on;
  bulkToggles.forEach(toggle => { toggle.checked = on; });

  const urlInput = document.getElementById('url');
  const bulkUrls = document.getElementById('bulkUrls');
  if (on && urlInput?.value.trim() && bulkUrls && !bulkUrls.value.trim()) {
    bulkUrls.value = urlInput.value.trim();
    bulkUrls.dispatchEvent(new Event('input'));
  } else if (!on && bulkUrls && urlInput && !urlInput.value.trim()) {
    const links = extractRecipeLinks(bulkUrls.value);
    if (links.length === 1) urlInput.value = links[0];
  }

  setAddRecipeMode('link');
  // Het andere formulier komt zacht binnen in plaats van in één klap. Geen
  // uitgaande animatie: dan hoef je nergens op te wachten.
  if (changed) {
    playEnter(on ? bulkRecipeForm : addRecipeForm, {
      from: 'translateY(4px)',
      duration: 180,
      easing: motionToken('--ease-out', 'cubic-bezier(0.25, 0.46, 0.45, 0.94)')
    });
  }
  // Focus naar de schakelaar in het formulier dat nu zichtbaar is, zodat je
  // met het toetsenbord niet je plek kwijtraakt.
  if (sourceToggle && document.activeElement === sourceToggle) {
    bulkToggles.find(toggle => toggle !== sourceToggle && toggle.offsetParent !== null)?.focus();
  }
}

bulkToggles.forEach(toggle => {
  toggle.addEventListener('change', () => setLinkBulkMode(toggle.checked, toggle));
});

/* ========= MEERDERE LINKS TEGELIJK =========
   Je plakt een stapel links, daarna loop je ze één voor één langs met
   hetzelfde soort formulier als bij één link. De informatie wordt op de
   achtergrond alvast opgehaald, zodat het volgende recept meestal al klaarstaat
   als je op 'Opslaan & volgende' tikt. */
const BULK_MAX_LINKS = 20;
// Twee tegelijk: snel genoeg, maar Instagram blokkeert ons IP sneller als we
// er een hele stapel tegelijk op afsturen.
const BULK_FETCH_CONCURRENCY = 2;

const bulkUrlsInput = document.getElementById('bulkUrls');
const bulkUrlCount = document.getElementById('bulkUrlCount');
const bulkStartBtn = document.getElementById('bulkStartBtn');
const bulkPasteStep = document.getElementById('bulkPasteStep');
const bulkReviewStep = document.getElementById('bulkReviewStep');
const bulkDoneStep = document.getElementById('bulkDoneStep');
const bulkProgressLabel = document.getElementById('bulkProgressLabel');
const bulkProgressBar = document.getElementById('bulkProgressBar');
const bulkRecipePhoto = document.getElementById('bulkRecipePhoto');
const bulkRecipeDomain = document.getElementById('bulkRecipeDomain');
const bulkRecipeLink = document.getElementById('bulkRecipeLink');
const bulkRecipeStatus = document.getElementById('bulkRecipeStatus');
const bulkTitleInput = document.getElementById('bulkTitle');
const bulkCaloriesInput = document.getElementById('bulkCalories');
const bulkSaveBtn = document.getElementById('bulkSaveBtn');
const bulkSkipBtn = document.getElementById('bulkSkipBtn');
const bulkSelectIds = ['bulkDishType', 'bulkMealCategory', 'bulkMealType', 'bulkTimeRequired'];
// Welk veld uit /api/recipe-info bij welke keuzelijst hoort.
const bulkInfoFieldBySelect = {
  bulkDishType: 'dish_type',
  bulkMealCategory: 'meal_category',
  bulkMealType: 'meal_type',
  bulkTimeRequired: 'time_required'
};

// Elk item: { url, status: 'pending'|'loading'|'ready', info,
//             result: null|'saved'|'skipped'|'existing', title }
let bulkItems = [];
let bulkIndex = 0;
let bulkActiveFetches = 0;
// Ophoger zodat antwoorden uit een afgebroken ronde niets meer aanraken.
let bulkSession = 0;

bulkSelectIds.forEach(id => {
  const select = document.getElementById(id);
  const source = document.getElementById(select?.dataset.optionsFrom || '');
  if (!select || !source) return;
  Array.from(source.options).forEach(opt => {
    select.appendChild(new Option(opt.textContent, opt.value));
  });
  createMultiSelect(select, select.dataset.fieldName);
});

// Vergelijkingssleutel voor 'staat dit recept er al in': geen hoofdletters,
// geen 'www.' en geen slash aan het eind.
function recipeUrlKey(url) {
  // Dezelfde Instagram-post kan als /p/, /reel/ of met '?igsh=…' gedeeld
  // worden; de code van de post is wat telt.
  const instagram = /instagram\.com\/(?:[^/?#]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i.exec(String(url || ''));
  if (instagram) return `instagram:${instagram[1]}`;
  return String(url || '').trim().toLowerCase()
    .replace(/^https?:\/\/(www\.)?/, '')
    .replace(/\/+$/, '');
}

// Haalt alle links uit willekeurige tekst. Een link zonder https:// (zoals
// 'www.ah.nl/...') telt ook, leestekens aan het eind van een zin niet.
function extractRecipeLinks(text) {
  const matches = String(text || '').match(/(?:https?:\/\/|www\.)[^\s<>"']+/gi) || [];
  const seen = new Set();
  const links = [];
  matches.forEach(raw => {
    let value = raw.replace(/[.,;:!?)\]}>]+$/, '');
    if (!/^https?:\/\//i.test(value)) value = `https://${value}`;
    let parsed;
    try {
      parsed = new URL(value);
    } catch (_err) {
      return;
    }
    const key = recipeUrlKey(parsed.toString());
    if (seen.has(key)) return;
    seen.add(key);
    links.push(parsed.toString());
  });
  return links;
}

function updateBulkUrlCount() {
  const links = extractRecipeLinks(bulkUrlsInput?.value);
  if (bulkStartBtn) bulkStartBtn.disabled = links.length === 0;
  if (!bulkUrlCount) return;
  if (!bulkUrlsInput.value.trim()) {
    bulkUrlCount.textContent = '';
  } else if (!links.length) {
    bulkUrlCount.textContent = 'Nog geen links gevonden.';
  } else if (links.length > BULK_MAX_LINKS) {
    bulkUrlCount.textContent = `${links.length} links gevonden. We nemen de eerste ${BULK_MAX_LINKS}.`;
  } else {
    bulkUrlCount.textContent = links.length === 1 ? '1 link gevonden.' : `${links.length} links gevonden.`;
  }
}

bulkUrlsInput?.addEventListener('input', updateBulkUrlCount);

function showBulkPhase(phase) {
  if (bulkPasteStep) bulkPasteStep.hidden = phase !== 'paste';
  if (bulkReviewStep) bulkReviewStep.hidden = phase !== 'review';
  if (bulkDoneStep) bulkDoneStep.hidden = phase !== 'done';
}

async function fetchExistingRecipeUrlKeys() {
  const params = new URLSearchParams();
  appendActiveDatabaseParam(params);
  const res = await fetch(`${API_BASE}/api/recipes?${params.toString()}`, { headers: authHeaders() });
  if (!res.ok) throw new Error('Kon je recepten niet ophalen.');
  const recipes = await res.json();
  // Een overgenomen recept is een eigen recept geworden; de originele link
  // staat dan als bron (source_note). Ook die telt, anders zou dezelfde post
  // er nog een keer in kunnen.
  return new Set((Array.isArray(recipes) ? recipes : [])
    .flatMap(recipe => [recipe.url, recipe.source_note])
    .filter(Boolean)
    .map(recipeUrlKey));
}

function pumpBulkFetches() {
  const session = bulkSession;
  while (bulkActiveFetches < BULK_FETCH_CONCURRENCY) {
    const item = bulkItems.find(entry => entry.status === 'pending');
    if (!item) return;
    item.status = 'loading';
    bulkActiveFetches += 1;
    fetch(`${API_BASE}/api/recipe-info?url=${encodeURIComponent(item.url)}`, { headers: authHeaders() })
      .then(res => res.json())
      .catch(() => ({ error: 'Kon geen informatie ophalen. Vul de gegevens zelf in.' }))
      .then(info => {
        if (session !== bulkSession) return;
        item.info = info || {};
        item.status = 'ready';
        if (bulkItems[bulkIndex] === item) renderBulkItem();
        else updateBulkQuickSave();
      })
      .finally(() => {
        if (session !== bulkSession) return;
        bulkActiveFetches -= 1;
        pumpBulkFetches();
      });
  }
}

function renderBulkProgress() {
  const reviewable = bulkItems.filter(item => item.result !== 'existing');
  const position = reviewable.indexOf(bulkItems[bulkIndex]) + 1;
  if (bulkProgressLabel) bulkProgressLabel.textContent = `Recept ${position} van ${reviewable.length}`;
  if (!bulkProgressBar) return;
  bulkProgressBar.innerHTML = reviewable.map(item => {
    const state = item === bulkItems[bulkIndex] ? 'current' : (item.result || 'todo');
    return `<li class="bulk-progress-step is-${state}"></li>`;
  }).join('');
}

function clearBulkMissingState() {
  bulkReviewStep?.querySelectorAll('.field-missing').forEach(el => el.classList.remove('field-missing'));
  bulkReviewStep?.querySelectorAll('.field-error-text').forEach(el => el.remove());
}

function setBulkFormDisabled(disabled) {
  bulkReviewStep?.querySelectorAll('.bulk-recipe-card input, .bulk-recipe-card .multi-select-trigger')
    .forEach(el => { el.disabled = disabled; });
  if (bulkSaveBtn) bulkSaveBtn.disabled = disabled;
}

function renderBulkItem() {
  const item = bulkItems[bulkIndex];
  if (!item) return;
  renderBulkProgress();
  updateBulkQuickSave();
  clearBulkMissingState();

  let domain = item.url;
  try {
    domain = new URL(item.url).hostname.replace(/^www\./, '');
  } catch (_err) {
    /* laat de hele url staan */
  }
  if (bulkRecipeDomain) bulkRecipeDomain.textContent = domain;
  if (bulkRecipeLink) bulkRecipeLink.href = item.url;

  if (bulkRecipePhoto) bulkRecipePhoto.innerHTML = '';

  bulkTitleInput.value = '';
  bulkCaloriesInput.value = '';
  bulkSelectIds.forEach(id => document.getElementById(id)?._multiSelectApi?.clear());

  if (item.status !== 'ready') {
    bulkRecipeStatus.className = 'bulk-recipe-status is-loading';
    bulkRecipeStatus.textContent = 'Gegevens ophalen...';
    setBulkFormDisabled(true);
    return;
  }

  setBulkFormDisabled(false);
  const info = item.info || {};
  if (info.title) bulkTitleInput.value = info.title;
  bulkSelectIds.forEach(id => {
    const value = info[bulkInfoFieldBySelect[id]];
    if (value) setMultiSelectValues(id, [value]);
  });
  if (info.calories != null) bulkCaloriesInput.value = info.calories;

  // Pas na de receptinformatie: voor Instagram leunt de foto op dezelfde
  // (gecachete) opvraag, zo gaat er geen tweede verzoek naar Instagram.
  const session = bulkSession;
  fetchRecipeImage(item.url).then(imageUrl => {
    if (!imageUrl || session !== bulkSession || bulkItems[bulkIndex] !== item || !bulkRecipePhoto) return;
    const img = document.createElement('img');
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.src = imageUrl;
    img.addEventListener('error', () => img.remove());
    bulkRecipePhoto.innerHTML = '';
    bulkRecipePhoto.appendChild(img);
    // Het lichtgroene vak blijft staan; de foto komt er met een fade overheen.
    revealPhoto(img, null);
  });

  // Wat na het invullen nog leeg is, markeren. Niet op info.missing leunen:
  // bij een geblokkeerde site stuurt de server die lijst niet mee. Calorieën
  // zijn optioneel en tellen niet mee.
  const missing = [bulkTitleInput, ...bulkSelectIds.map(id => document.getElementById(id))]
    .filter(input => input && !isFilled(input));
  missing.forEach(input => {
    input.classList.add('field-missing');
    if (input._multiSelectApi) input.nextElementSibling?.classList.add('field-missing');
  });

  // Eén korte regel onder de sitenaam; de gemarkeerde velden vertellen de rest.
  if (info.error) {
    bulkRecipeStatus.className = 'bulk-recipe-status is-warning';
    bulkRecipeStatus.textContent = info.blocked
      ? 'Deze site laat zich niet uitlezen, vul zelf aan'
      : info.error;
  } else if (!missing.length) {
    bulkRecipeStatus.className = 'bulk-recipe-status is-complete';
    bulkRecipeStatus.textContent = 'Alles gevonden';
  } else {
    bulkRecipeStatus.className = 'bulk-recipe-status is-warning';
    bulkRecipeStatus.textContent = 'Niet alles gevonden, vul aan wat je weet';
  }
}

// Een gemarkeerd veld is ingevuld: de markering mag weg.
[bulkTitleInput, ...bulkSelectIds.map(id => document.getElementById(id))].forEach(input => {
  if (!input) return;
  input.addEventListener(input.tagName === 'SELECT' ? 'change' : 'input', () => {
    if (!isFilled(input)) return;
    input.classList.remove('field-missing');
    if (input._multiSelectApi) input.nextElementSibling?.classList.remove('field-missing');
    input.closest('.add-recipe-field')?.querySelector('.field-error-text')?.remove();
  });
});

/* ---- Kleine binnenkomers ----
   Via de Web Animations API: geen klassen om op te ruimen, en een nieuwe
   animatie op hetzelfde element vervangt de vorige (snel achter elkaar tikken
   stapelt dus niets op). Bij 'minder beweging' blijft er alleen een korte
   fade over, zonder verschuiven of opploppen. */
const ENTER_ANIMATION_ID = 'kk-enter';

function motionToken(name, fallback) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

function playEnter(el, { from, duration, easing, delay = 0 }) {
  if (!el?.animate) return;
  el.getAnimations().forEach(anim => {
    if (anim.id === ENTER_ANIMATION_ID) anim.cancel();
  });
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const keyframes = reduce
    ? [{ opacity: 0 }, { opacity: 1 }]
    : [{ opacity: 0, transform: from }, { opacity: 1, transform: 'none' }];
  const anim = el.animate(keyframes, {
    duration: reduce ? Math.min(duration, 150) : duration,
    easing: reduce ? 'ease-out' : easing,
    delay: reduce ? 0 : delay,
    // Tijdens de wachttijd van een volgende regel al onzichtbaar staan.
    fill: 'backwards'
  });
  anim.id = ENTER_ANIMATION_ID;
}

// Volgende recept: de inhoud komt van rechts binnen, zodat je ziet dat er iets
// veranderd is (de opbouw is per recept precies hetzelfde). De kaart zelf en
// de knoppen blijven staan.
function playNextBulkItemEnter() {
  const easing = motionToken('--ease-standard', 'cubic-bezier(0.32, 0.72, 0, 1)');
  bulkReviewStep?.querySelectorAll('.bulk-recipe-head, .bulk-recipe-card .add-recipe-grid')
    .forEach(el => playEnter(el, { from: 'translateX(12px)', duration: 220, easing }));
}

function goToNextBulkItem() {
  let next = bulkIndex + 1;
  while (next < bulkItems.length && bulkItems[next].result) next += 1;
  if (next >= bulkItems.length) {
    finishBulk();
    return;
  }
  bulkIndex = next;
  renderBulkItem();
  playNextBulkItemEnter();
  bulkReviewStep?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function finishBulk() {
  bulkSession += 1;
  const saved = bulkItems.filter(item => item.result === 'saved');
  const labels = {
    saved: 'Toegevoegd',
    skipped: 'Overgeslagen',
    existing: 'Stond er al in',
    open: 'Niet behandeld'
  };

  document.getElementById('bulkDoneTitle').textContent = saved.length === 1
    ? '1 recept toegevoegd'
    : `${saved.length} recepten toegevoegd`;
  document.getElementById('bulkDoneSubtitle').textContent = saved.length
    ? 'Ze staan in je overzicht.'
    : 'Er is deze keer niets nieuws bij gekomen.';
  document.getElementById('bulkDoneList').innerHTML = bulkItems.map(item => {
    const state = item.result || 'open';
    return `<li class="bulk-done-item is-${state}">
      <span class="bulk-done-name">${escapeHtml(item.title || recipeUrlKey(item.url))}</span>
      <span class="bulk-done-state">${labels[state]}</span>
    </li>`;
  }).join('');

  showBulkPhase('done');
  playBulkDoneEnter();
  bulkDoneStep?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (saved.length) fetchAllRecipes();
}

// Klaar: een zeldzaam succesmoment, de enige plek met een speels effect. Het
// vinkje ploept op en de regels komen kort na elkaar binnen. De knoppen doen
// niet mee, die zijn meteen bruikbaar.
function playBulkDoneEnter() {
  if (!bulkDoneStep) return;
  playEnter(bulkDoneStep.querySelector('.add-recipe-step-badge'), {
    from: 'scale(0.6)',
    duration: 400,
    easing: motionToken('--ease-spring', 'cubic-bezier(0.34, 1.56, 0.64, 1)')
  });
  const easing = motionToken('--ease-out', 'cubic-bezier(0.25, 0.46, 0.45, 0.94)');
  bulkDoneStep.querySelectorAll('.bulk-done-item').forEach((row, index) => {
    // Na een stuk of acht regels niet verder oplopen: anders wacht de
    // laatste van twintig bijna een seconde.
    const delay = 80 + Math.min(index, 8) * 40;
    playEnter(row, { from: 'translateY(6px)', duration: 220, easing, delay });
  });
}

function resetBulk() {
  bulkSession += 1;
  bulkItems = [];
  bulkIndex = 0;
  bulkActiveFetches = 0;
  if (bulkUrlsInput) bulkUrlsInput.value = '';
  updateBulkUrlCount();
  showBulkPhase('paste');
}

async function startBulk() {
  if (!(await ensureLoggedInForAdding())) return;
  const links = extractRecipeLinks(bulkUrlsInput?.value).slice(0, BULK_MAX_LINKS);
  if (!links.length) return;

  addMessageDiv.innerHTML = '';
  bulkStartBtn.disabled = true;
  const originalText = bulkStartBtn.textContent;
  bulkStartBtn.textContent = 'Bezig...';

  let existingKeys = new Set();
  try {
    existingKeys = await fetchExistingRecipeUrlKeys();
  } catch (err) {
    // Zonder die lijst kunnen we dubbele recepten niet vooraf wegfilteren,
    // maar toevoegen werkt gewoon.
    console.error(err);
  } finally {
    bulkStartBtn.disabled = false;
    bulkStartBtn.textContent = originalText;
  }

  bulkSession += 1;
  bulkActiveFetches = 0;
  bulkItems = links.map(url => {
    const exists = existingKeys.has(recipeUrlKey(url));
    return { url, status: exists ? 'ready' : 'pending', info: null, result: exists ? 'existing' : null, title: '' };
  });

  const firstOpen = bulkItems.findIndex(item => !item.result);
  if (firstOpen === -1) {
    addMessageDiv.innerHTML = `<p style="color:#8a6d3b;">${links.length === 1 ? 'Dit recept staat' : 'Deze recepten staan'} al in je kookboek.</p>`;
    return;
  }

  bulkIndex = firstOpen;
  showBulkPhase('review');
  pumpBulkFetches();
  renderBulkItem();
  bulkReviewStep?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function saveCurrentBulkItem() {
  const item = bulkItems[bulkIndex];
  if (!item || item.status !== 'ready') return;

  const title = bulkTitleInput.value.trim();
  clearBulkMissingState();
  if (!title) {
    setMissingState(bulkTitleInput, 'Een titel is verplicht.');
    bulkTitleInput.focus();
    return;
  }

  bulkSaveBtn.disabled = true;
  try {
    const saved = await postBulkRecipe(readBulkFormBody(item));
    item.result = 'saved';
    item.title = title;
    showRecipeAddedToast(saved?.own ? 'Recept overgenomen in je kookboek!' : 'Recept toegevoegd!');
    goToNextBulkItem();
  } catch (err) {
    console.error(err);
    bulkRecipeStatus.className = 'bulk-recipe-status is-error';
    bulkRecipeStatus.textContent = err.message;
  } finally {
    bulkSaveBtn.disabled = false;
  }
}

// Slaat één recept op; bij een fout volgt een Error met een leesbare melding.
async function postBulkRecipe(bodyData) {
  let res;
  try {
    res = await fetch(`${API_BASE}/api/recipes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(withActiveDatabaseBody(bodyData))
    });
  } catch (_err) {
    throw new Error('Server niet bereikbaar. Probeer het nog eens.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(data.error || 'Opslaan mislukt. Probeer het nog eens.');
  return data;
}

function readBulkFormBody(item) {
  const cal = bulkCaloriesInput.value.trim();
  return {
    title: bulkTitleInput.value.trim(),
    url: item.url,
    dish_type: getSelectedValues(document.getElementById('bulkDishType')),
    meal_category: getSelectedValues(document.getElementById('bulkMealCategory')),
    meal_type: getSelectedValues(document.getElementById('bulkMealType')),
    time_required: getSelectedValues(document.getElementById('bulkTimeRequired')),
    calories: cal ? parseInt(cal, 10) : null
  };
}

/* ---- Snel opslaan ----
   Een recept is 'compleet' als de titel en alle vier de keuzelijsten
   automatisch gevonden zijn. Die hoef je niet één voor één te bevestigen. */
function isBulkItemComplete(item) {
  const info = item.info;
  return item.status === 'ready' && !item.result && !!info && !info.error && !!info.title
    && Object.values(bulkInfoFieldBySelect).every(field => !!info[field]);
}

function bulkBodyFromInfo(item) {
  const { info } = item;
  return {
    title: info.title,
    url: item.url,
    dish_type: [info.dish_type],
    meal_category: [info.meal_category],
    meal_type: [info.meal_type],
    time_required: [info.time_required],
    calories: info.calories ?? null
  };
}

function updateBulkQuickSave() {
  const box = document.getElementById('bulkQuickSave');
  const btn = document.getElementById('bulkQuickSaveBtn');
  if (!box || !btn || btn.disabled) return;
  const count = bulkItems.filter(isBulkItemComplete).length;
  // Bij één compleet recept is dit gewoon 'Opslaan & volgende'.
  const show = count >= 2;
  // Via een klasse in plaats van 'hidden': dan kan de balk openschuiven in
  // plaats van de kaart eronder in één klap omlaag te duwen.
  box.classList.toggle('is-visible', show);
  box.setAttribute('aria-hidden', String(!show));
  if (!show) return;
  document.getElementById('bulkQuickSaveText').textContent = `${count} recepten zijn al compleet.`;
  btn.textContent = 'Sla ze direct op';
}

async function quickSaveCompleteBulkItems() {
  const btn = document.getElementById('bulkQuickSaveBtn');
  const complete = bulkItems.filter(isBulkItemComplete);
  if (!btn || !complete.length) return;

  const session = bulkSession;
  btn.disabled = true;
  btn.textContent = 'Bezig...';
  let saved = 0;
  for (const item of complete) {
    // Bij het recept dat open staat tellen jouw aanpassingen, niet wat we vonden.
    const body = item === bulkItems[bulkIndex] ? readBulkFormBody(item) : bulkBodyFromInfo(item);
    if (!body.title) continue;
    try {
      await postBulkRecipe(body);
      item.result = 'saved';
      item.title = body.title;
      saved += 1;
    } catch (err) {
      // Mislukt: blijft open staan, dan kun je het gewoon nog langslopen.
      console.error(err);
    }
    if (session !== bulkSession) break;
  }
  btn.disabled = false;
  if (session !== bulkSession) return;

  if (saved) showRecipeAddedToast(saved === 1 ? 'Recept toegevoegd!' : `${saved} recepten toegevoegd!`);
  if (bulkItems[bulkIndex]?.result) {
    goToNextBulkItem();
  } else {
    renderBulkProgress();
    updateBulkQuickSave();
  }
}

document.getElementById('bulkQuickSaveBtn')?.addEventListener('click', quickSaveCompleteBulkItems);

// Enter in een veld of de hoofdknop: in de plakstap beginnen, daarna opslaan.
bulkRecipeForm?.addEventListener('submit', e => {
  e.preventDefault();
  if (bulkReviewStep && !bulkReviewStep.hidden) saveCurrentBulkItem();
  else if (bulkPasteStep && !bulkPasteStep.hidden) startBulk();
});

bulkSkipBtn?.addEventListener('click', () => {
  const item = bulkItems[bulkIndex];
  if (!item) return;
  item.result = 'skipped';
  item.title = bulkTitleInput.value.trim() || item.info?.title || '';
  goToNextBulkItem();
});

document.getElementById('bulkStopBtn')?.addEventListener('click', async () => {
  const remaining = bulkItems.filter(item => !item.result).length;
  const stop = await openConfirmModal({
    title: 'Stoppen met toevoegen?',
    message: `Er ${remaining === 1 ? 'staat nog 1 recept' : `staan nog ${remaining} recepten`} open. Wat je al hebt opgeslagen, blijft bewaard.`,
    confirmLabel: 'Stoppen',
    cancelLabel: 'Doorgaan'
  });
  if (!stop) return;
  bulkItems.forEach(item => {
    if (!item.title) item.title = item.info?.title || '';
  });
  finishBulk();
});

document.getElementById('bulkAgainBtn')?.addEventListener('click', () => {
  resetBulk();
  bulkUrlsInput?.focus();
});

document.getElementById('bulkToOverviewBtn')?.addEventListener('click', () => {
  resetBulk();
  document.querySelector('.nav-tabs a[href="#overzichtRecepten"]')?.click();
});

// Foto's van een telefoon zijn zo een paar megabyte. In de browser verkleinen
// scheelt uploadtijd en houdt de database klein.
function resizeImageToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();

    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const scale = Math.min(1, OWN_PHOTO_MAX_EDGE / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));

      const ctx = canvas.getContext('2d');
      if (!ctx) return reject(new Error('Kon de foto niet verwerken.'));
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      try {
        resolve(canvas.toDataURL('image/jpeg', OWN_PHOTO_QUALITY));
      } catch (err) {
        reject(err);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Kon de foto niet lezen.'));
    };

    img.src = objectUrl;
  });
}

function showOwnPhotoPreview(dataUrl) {
  if (!ownPhotoPreview) return;
  ownRecipePhotoData = dataUrl;

  if (dataUrl) {
    ownPhotoPreview.classList.remove('is-empty');
    ownPhotoPreview.innerHTML = '';
    const img = document.createElement('img');
    img.src = dataUrl;
    img.alt = 'Voorbeeld van de gekozen foto';
    ownPhotoPreview.appendChild(img);
    if (ownPhotoRemoveBtn) ownPhotoRemoveBtn.hidden = false;
    return;
  }

  ownPhotoPreview.classList.add('is-empty');
  ownPhotoPreview.innerHTML = '<span class="own-photo-placeholder">Nog geen foto</span>';
  if (ownPhotoRemoveBtn) ownPhotoRemoveBtn.hidden = true;
  if (ownPhotoInput) ownPhotoInput.value = '';
}

ownPhotoInput?.addEventListener('change', async () => {
  const file = ownPhotoInput.files && ownPhotoInput.files[0];
  if (!file) return showOwnPhotoPreview(null);

  try {
    showOwnPhotoPreview(await resizeImageToDataUrl(file));
  } catch (err) {
    console.error(err);
    showOwnPhotoPreview(null);
    if (addMessageDiv) {
      addMessageDiv.innerHTML = '<p style="color:red;">Die foto konden we niet verwerken. Probeer een JPG, PNG of WebP.</p>';
    }
  }
});

ownPhotoRemoveBtn?.addEventListener('click', () => showOwnPhotoPreview(null));

/* ========= STAPPEN-BOUWER =========
   De bereiding staat als losse regels in de database. In plaats van één lap
   tekst typ je per stap; het lijstje nummert zichzelf en groeit mee. Enter
   maakt de volgende stap, backspace in een lege stap haalt hem weer weg —
   dezelfde reflexen als in een notitie-app, zodat je handen aan het toetsenbord
   kunnen blijven. */
const STEP_BUILDER_MIN_ROWS = 3;

function createStepBuilder(listEl, addBtn) {
  if (!listEl) return null;

  // Meebewegen met de tekst: een stap van drie regels hoort ook drie regels
  // hoog te zijn, anders scroll je binnen een veldje van 40 pixels.
  function autoGrow(textarea) {
    textarea.style.height = 'auto';
    textarea.style.height = `${textarea.scrollHeight}px`;
  }

  function rows() {
    return Array.from(listEl.querySelectorAll('.step-row'));
  }

  // Nummers en de zichtbaarheid van de kruisjes kloppen na elke wijziging: bij
  // één overgebleven stap valt er niets te verwijderen.
  function refresh() {
    const all = rows();
    all.forEach((row, index) => {
      const num = row.querySelector('.step-row-num');
      if (num) num.textContent = String(index + 1);
      const remove = row.querySelector('.step-remove-btn');
      if (remove) remove.hidden = all.length <= 1;
    });
  }

  function removeRow(row) {
    if (rows().length <= 1) return;
    const next = row.nextElementSibling || row.previousElementSibling;

    // Van de gemeten hoogte naar nul, zodat de stappen eronder meeschuiven in
    // plaats van te verspringen.
    row.style.height = `${row.offsetHeight}px`;
    row.classList.add('is-leaving');
    // Reflow afdwingen, anders ziet de browser alleen de eindhoogte en slaat hij
    // de overgang over. Werkt ook in een tabblad op de achtergrond, waar
    // requestAnimationFrame stilstaat.
    void row.offsetWidth;
    row.style.height = '0px';
    row.style.opacity = '0';

    const done = () => {
      if (!row.isConnected) return;
      row.remove();
      refresh();
    };
    row.addEventListener('transitionend', done, { once: true });
    setTimeout(done, 400);

    next?.querySelector('.step-row-input')?.focus();
  }

  function addRow(value = '', { focus = false, after = null, animate = false } = {}) {
    const row = document.createElement('li');
    row.className = 'step-row';
    if (animate) row.classList.add('is-entering');

    const num = document.createElement('span');
    num.className = 'step-row-num';
    num.setAttribute('aria-hidden', 'true');

    const input = document.createElement('textarea');
    input.className = 'step-row-input';
    input.rows = 1;
    input.maxLength = 2000;
    input.placeholder = 'Beschrijf deze stap';
    input.value = value;

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'step-remove-btn';
    remove.setAttribute('aria-label', 'Deze stap verwijderen');
    remove.innerHTML = '<i class="fas fa-times" aria-hidden="true"></i>';

    row.append(num, input, remove);
    if (after && after.parentElement === listEl) after.after(row);
    else listEl.appendChild(row);

    input.addEventListener('input', () => autoGrow(input));
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        addRow('', { focus: true, after: row, animate: true });
        return;
      }
      // Een lege stap wegtikken voelt logischer dan naar het kruisje reiken.
      if (e.key === 'Backspace' && input.value === '' && rows().length > 1) {
        e.preventDefault();
        removeRow(row);
      }
    });
    remove.addEventListener('click', () => removeRow(row));

    refresh();
    autoGrow(input);

    if (animate) {
      void row.offsetWidth;
      row.classList.remove('is-entering');
    }
    if (focus) input.focus();
    return row;
  }

  function setValues(values) {
    listEl.innerHTML = '';
    const steps = (Array.isArray(values) ? values : []).filter(v => String(v).trim());
    steps.forEach(step => addRow(step));
    while (rows().length < STEP_BUILDER_MIN_ROWS) addRow('');
    refresh();
  }

  function getValues() {
    return rows()
      .map(row => row.querySelector('.step-row-input')?.value.trim() || '')
      .filter(Boolean);
  }

  addBtn?.addEventListener('click', () => addRow('', { focus: true, animate: true }));

  setValues([]);
  return { getValues, setValues, reset: () => setValues([]) };
}

const ownStepBuilder = createStepBuilder(
  document.getElementById('ownStepsList'),
  document.getElementById('ownStepAddBtn')
);

ownRecipeForm?.addEventListener('submit', async e => {
  e.preventDefault();
  if (!(await ensureLoggedInForAdding())) return;

  const readValue = id => document.getElementById(id)?.value.trim() || '';
  const readNumber = id => {
    const raw = readValue(id);
    return raw ? parseInt(raw, 10) : null;
  };

  const noteText = readValue('ownRecipeNote');
  const bodyData = {
    title:         readValue('ownTitle'),
    dish_type:     getSelectedValues(document.getElementById('ownDishType')),
    meal_category: getSelectedValues(document.getElementById('ownMealCategory')),
    meal_type:     getSelectedValues(document.getElementById('ownMealType')),
    time_required: getSelectedValues(document.getElementById('ownTimeRequired')),
    calories:      readNumber('ownCalories'),
    ingredients:   document.getElementById('ownIngredients')?.value.trim() || '',
    instructions:  (ownStepBuilder?.getValues() || []).join('\n'),
    photo:         ownRecipePhotoData || null
  };

  if (!bodyData.title) {
    addMessageDiv.innerHTML = '<p style="color:red;">Geef je recept een titel.</p>';
    return;
  }

  const submitBtn = ownRecipeForm.querySelector('button[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;

  try {
    const res = await fetch(`${API_BASE}/api/recipes/own`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(withActiveDatabaseBody(bodyData))
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || d.error) {
      addMessageDiv.innerHTML = `<p style="color:red;">${d.error || 'Er ging iets mis bij het opslaan van het recept.'}</p>`;
      return;
    }

    let toastMessage = 'Recept toegevoegd!';
    let inlineMessage = '';
    if (noteText && d.id) {
      try {
        await saveRecipeNote(d.id, d.url, noteText);
        toastMessage = 'Recept en notitie toegevoegd!';
      } catch (noteErr) {
        console.error(noteErr);
        inlineMessage = '<p style="color:#8a6d3b;">Recept toegevoegd, maar de notitie kon niet meteen worden opgeslagen. Je kunt die later alsnog toevoegen.</p>';
      }
    }

    const joinField = val => Array.isArray(val) ? val.filter(Boolean).join(', ') : (val || '');
    const addedRecipe = {
      id: d.id || '',
      title: bodyData.title,
      url: d.url || '',
      dish_type: joinField(bodyData.dish_type),
      meal_category: joinField(bodyData.meal_category),
      meal_type: joinField(bodyData.meal_type),
      time_required: joinField(bodyData.time_required),
      calories: bodyData.calories
    };

    addMessageDiv.innerHTML = inlineMessage;
    showRecipeAddedToast(toastMessage);
    ownRecipeForm.reset();
    showOwnPhotoPreview(null);
    ownStepBuilder?.reset();
    ['ownDishType', 'ownMealCategory', 'ownMealType', 'ownTimeRequired']
      .forEach(id => document.getElementById(id)?._multiSelectApi?.clear());

    // De net gemaakte foto zit nog onder de oude cache-sleutel (leeg), dus die
    // vergeten we; de kaart haalt hem daarna opnieuw op.
    recipeImageCache.delete(addedRecipe.url);

    fetchAllRecipes();
    if (addedRecipe.id && addedRecipe.url) {
      transitionFromToastToRecipePreview(addedRecipe);
    }
  } catch (err) {
    console.error(err);
    addMessageDiv.innerHTML = '<p style="color:red;">Server niet bereikbaar.</p>';
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
});

/* ========= OVERZICHT RECEPTEN (TAB 3) ========= */
const allRecipesDiv = document.getElementById('allRecipes');
const openRecipePacksBtn = document.getElementById('openRecipePacksBtn');
const overviewListBtn = document.getElementById('overviewListBtn');
const overviewGridBtn = document.getElementById('overviewGridBtn');
const overviewListContainer = document.getElementById('overviewListContainer');
const overviewGridContainer = document.getElementById('overviewGridContainer');
const overviewPagination = document.getElementById('overviewPagination');
const overviewSearchInput = document.getElementById('overviewSearchInput');
const overviewSearchClear = document.getElementById('overviewSearchClear');
const OVERVIEW_PAGE_SIZE = 9;
let overviewAllRecipes = [];
let overviewCurrentPage = 1;
// Raster is de standaardweergave; de lijst is er voor het bewerken.
let overviewViewMode = 'grid';
let overviewSearchTerm = '';
let overviewCarouselCleanup = () => {};

// Zelfde kaartacties (notitie, 'Toevoegen aan...') als bij 'Kies een recept'.
overviewGridContainer?.addEventListener('click', onRecipeCardClick);

if (overviewSearchInput) {
  overviewSearchInput.addEventListener('input', () => {
    overviewSearchTerm = overviewSearchInput.value.trim().toLowerCase();
    if (overviewSearchClear) overviewSearchClear.hidden = overviewSearchTerm === '';
    overviewCurrentPage = 1;
    renderOverviewPage();
  });
}
overviewSearchClear?.addEventListener('click', () => {
  overviewSearchTerm = '';
  if (overviewSearchInput) overviewSearchInput.value = '';
  overviewSearchClear.hidden = true;
  overviewCurrentPage = 1;
  renderOverviewPage();
  overviewSearchInput?.focus();
});

function getOverviewFilteredRecipes() {
  if (!overviewSearchTerm) return overviewAllRecipes;
  return overviewAllRecipes.filter(r => (r.title || '').toLowerCase().includes(overviewSearchTerm));
}
openRecipePacksBtn?.addEventListener('click', () => {
  openRecipeSwipeFlow({ fromOnboarding: false });
});

if (overviewListBtn && overviewGridBtn) {
  overviewListBtn.addEventListener('click', () => {
    overviewViewMode = 'list';
    applyOverviewViewMode();
  });
  overviewGridBtn.addEventListener('click', () => {
    overviewViewMode = 'grid';
    applyOverviewViewMode();
  });
}

function applyOverviewViewMode() {
  // Sluit open multi-select menus zodat ze niet overlappen bij wisselen
  document.querySelectorAll('.multi-select.open').forEach(ms => ms.classList.remove('open'));

  const isList = overviewViewMode === 'list';
  if (overviewListBtn) overviewListBtn.classList.toggle('active', isList);
  if (overviewGridBtn) overviewGridBtn.classList.toggle('active', !isList);
  if (overviewListContainer) {
    overviewListContainer.style.display = isList ? '' : 'none';
    overviewListContainer.style.visibility = isList ? '' : 'hidden';
  }
  if (overviewGridContainer) overviewGridContainer.classList.toggle('active', !isList);
  // In het raster swipe je door alle recepten; bladeren is er alleen voor de lijst.
  if (overviewPagination) overviewPagination.hidden = !isList;
}

// Paginanummering: vorige/volgende-pijlen, de eerste en laatste pagina, en
// rond de huidige pagina een paar buren; de rest wordt '…'. Altijd hetzelfde
// aantal plekken, zodat de rij niet verspringt terwijl je doorklikt:
//   desktop (7):  ‹ 1 2 3 4 5 … 23 ›   ‹ 1 … 6 [7] 8 … 23 ›   ‹ 1 … 19 20 21 22 23 ›
//   telefoon (5): ‹ 1 2 3 … 23 ›       ‹ 1 … [7] … 23 ›       ‹ 1 … 21 22 23 ›
function paginationItems(currentPage, totalPages, siblings) {
  const slots = 2 * siblings + 5;
  const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  if (totalPages <= slots) return range(1, totalPages);
  if (currentPage <= siblings + 3) return [...range(1, slots - 2), '…', totalPages];
  if (currentPage >= totalPages - siblings - 2) return [1, '…', ...range(totalPages - slots + 3, totalPages)];
  return [1, '…', ...range(currentPage - siblings, currentPage + siblings), '…', totalPages];
}

function buildPaginationHtml(currentPage, totalPages) {
  const siblings = window.matchMedia('(max-width: 600px)').matches ? 0 : 1;
  const items = paginationItems(currentPage, totalPages, siblings);

  const pageButton = p => p === currentPage
    ? `<button type="button" class="overview-page-btn active" data-page="${p}" aria-current="page" aria-label="Pagina ${p}, huidige pagina">${p}</button>`
    : `<button type="button" class="overview-page-btn" data-page="${p}" aria-label="Pagina ${p}">${p}</button>`;
  const arrowButton = (p, dir) => {
    const label = dir === 'prev' ? 'Vorige pagina' : 'Volgende pagina';
    const icon = dir === 'prev' ? 'fa-chevron-left' : 'fa-chevron-right';
    const disabled = p < 1 || p > totalPages;
    return `<button type="button" class="overview-page-btn overview-page-arrow" ${disabled ? 'disabled' : `data-page="${p}"`} aria-label="${label}"><i class="fas ${icon}" aria-hidden="true"></i></button>`;
  };

  let html = arrowButton(currentPage - 1, 'prev');
  items.forEach(item => {
    html += item === '…'
      ? '<span class="overview-page-gap" aria-hidden="true">…</span>'
      : pageButton(item);
  });
  html += arrowButton(currentPage + 1, 'next');
  return html;
}

function renderOverviewPagination(totalItems) {
  if (!overviewPagination) return;
  const totalPages = Math.max(1, Math.ceil(totalItems / OVERVIEW_PAGE_SIZE));
  if (totalPages <= 1) {
    overviewPagination.innerHTML = '';
    return;
  }

  overviewPagination.innerHTML = buildPaginationHtml(overviewCurrentPage, totalPages);
  overviewPagination.querySelectorAll('.overview-page-btn[data-page]').forEach(btn => {
    btn.addEventListener('click', () => {
      overviewCurrentPage = Number(btn.dataset.page);
      renderOverviewPage();
      // De knoppen staan onder de recepten: terug naar boven, anders kijk je
      // na het klikken naar het einde van de nieuwe pagina.
      const top = overviewPagination.parentElement?.getBoundingClientRect().top;
      if (top !== undefined && top < 0) {
        window.scrollTo({ top: window.scrollY + top - 90, behavior: 'smooth' });
      }
    });
  });
}

// Telefoon gekanteld over de 600px-grens: de nummering heeft dan meer of
// minder buren nodig. Alleen de knoppen opnieuw, niet de hele pagina.
window.matchMedia('(max-width: 600px)').addEventListener('change', () => {
  if (overviewPagination?.childElementCount) {
    renderOverviewPagination(getOverviewFilteredRecipes().length);
  }
});

function renderOverviewPage() {
  overviewCarouselCleanup();
  overviewCarouselCleanup = () => {};
  allRecipesDiv.innerHTML = '';
  if (overviewGridContainer) overviewGridContainer.innerHTML = '';

  // Voorbeeld-banner tonen voor niet-ingelogde bezoekers.
  const guest = isGuestUser();
  const overviewGuestBanner = document.getElementById('overviewGuestBanner');
  if (overviewGuestBanner) overviewGuestBanner.innerHTML = guest ? guestDemoBannerHtml() : '';

  if (!overviewAllRecipes || overviewAllRecipes.length === 0) {
    allRecipesDiv.innerHTML = `<tr><td colspan="10">${emptyDatabaseHtml()}</td></tr>`;
    if (overviewGridContainer) overviewGridContainer.innerHTML = emptyDatabaseHtml();
    renderOverviewPagination(0);
    applyOverviewViewMode();
    return;
  }

  const filteredRecipes = getOverviewFilteredRecipes();

  if (filteredRecipes.length === 0) {
    const msg = `Geen recepten gevonden voor “${overviewSearchInput?.value.trim() || ''}”.`;
    allRecipesDiv.innerHTML = `<tr><td colspan="10">${msg}</td></tr>`;
    if (overviewGridContainer) overviewGridContainer.innerHTML = `<p>${msg}</p>`;
    renderOverviewPagination(0);
    applyOverviewViewMode();
    return;
  }

  const dishOpt  = ["Kip","Rund","Varken","Brood","Hartig","Hartige taart","Ovenschotel","Pasta","Rijst","Soep","Taart & cake","Vegetarisch","Vis","Wraps","Zoet"];
  const catOpt   = ["Bakken","Dessert","Dressings, sauzen & dips","Drinken","Hoofdgerecht","Lunch","Ontbijt","Salade","Snacks"];
  const mealOpt  = ["Sporten","Normaal","Cheaten"];
  const timeOpt  = ["Onder de 30 minuten","30 - 45 minuten","45 minuten - 1 uur","1 - 2 uur","langer dan 2 uur"];

  const totalPages = Math.max(1, Math.ceil(filteredRecipes.length / OVERVIEW_PAGE_SIZE));
  if (overviewCurrentPage > totalPages) overviewCurrentPage = totalPages;
  const startIdx = (overviewCurrentPage - 1) * OVERVIEW_PAGE_SIZE;
  const pageRecipes = filteredRecipes.slice(startIdx, startIdx + OVERVIEW_PAGE_SIZE);

  let html = '';
  pageRecipes.forEach(r => {
    const cals = r.calories ?? '';
    const safeUrl = encodeURIComponent(r.url || '');
    const safeTitle = escapeAttr(r.title || 'Recept');
    const displayTitle = escapeHtml(r.title || '');
    const displayUrl = escapeHtml(r.url || '');
    const safeCals = escapeAttr(cals);
    if (guest) {
      // Read-only rij voor bezoekers: geen bewerkbare velden of knoppen.
      html += `
        <tr data-id="${escapeAttr(r.id)}">
          <td class="overview-image-cell" data-url="${safeUrl}" data-title="${safeTitle}">
            <div class="recipe-thumb-skeleton"></div>
          </td>
          <td>${displayTitle}</td>
          <td><a href="${safeRecipeHref(r.url)}" target="_blank" rel="noopener noreferrer">${displayUrl}</a></td>
          <td>${escapeHtml(r.dish_type || '-')}</td>
          <td>${escapeHtml(r.meal_category || '-')}</td>
          <td>${escapeHtml(r.meal_type || '-')}</td>
          <td>${escapeHtml(r.time_required || '-')}</td>
          <td>${cals === '' ? '-' : escapeHtml(cals)}</td>
          <td colspan="2" class="overview-guest-locked">Alleen voorbeeld</td>
        </tr>`;
    } else {
      html += `
        <tr data-id="${escapeAttr(r.id)}">
          <td class="overview-image-cell" data-url="${safeUrl}" data-title="${safeTitle}">
            <div class="recipe-thumb-skeleton"></div>
          </td>
          <td contenteditable>${displayTitle}</td>
          ${isOwnRecipeUrl(r.url)
            ? `<td class="overview-own-url"><a href="${safeRecipeHref(r.url)}">Eigen recept op Kookkeuze</a></td>`
            : `<td contenteditable>${displayUrl}</td>`}
          <td>${dropdown(dishOpt,  r.dish_type, 'Soort')}</td>
          <td>${dropdown(catOpt,   r.meal_category, 'Menugang')}</td>
          <td>${dropdown(mealOpt,  r.meal_type, 'Doel gerecht')}</td>
          <td>${dropdown(timeOpt,  r.time_required, 'Tijd')}</td>
          <td><input class="calories-field" type="number" value="${safeCals}" /></td>
          <td><button class="green-btn edit-btn">Opslaan</button></td>
          <td><button class="danger-btn delete-btn">Verwijder</button></td>
        </tr>`;
    }
  });

  // Dezelfde swipe-rij als bij de zoekresultaten, met alle recepten erin; de
  // paginanummers horen alleen bij de bewerklijst. De guest-banner staat hier
  // al boven het overzicht, dus die niet nog een keer.
  allRecipesDiv.innerHTML = html;
  if (overviewGridContainer) {
    overviewGridContainer.innerHTML = buildRecipeCarouselHtml(filteredRecipes, {}, 'Je recepten');
    overviewCarouselCleanup = initRecipeCarousel(overviewGridContainer);
  }

  hydrateOverviewImages();
  hydrateResultImages();
  refreshRecipeNoteButtons();
  document.querySelectorAll('.overview-multi-select').forEach(select => {
    createMultiSelect(select, select.dataset.placeholder || 'Selecteer');
  });
  renderOverviewPagination(filteredRecipes.length);
  applyOverviewViewMode();
  document.querySelectorAll('.edit-btn').forEach(b => b.addEventListener('click', onUpdateRecipe));
  document.querySelectorAll('.delete-btn').forEach(b => b.addEventListener('click', onDeleteRecipe));
}

function fetchAllRecipes() {
  // Guests zien hier de demo-database; ingelogde gebruikers hun eigen database.
  const params = new URLSearchParams();
  appendActiveDatabaseParam(params);
  fetch(`${API_BASE}/api/recipes?${params.toString()}`, {
    headers: authHeaders() // ✅ JWT meesturen
  })
    .then(r => r.json())
    .then(showAllRecipes)
    .catch(console.error);
}

function showAllRecipes(recipes) {
  overviewAllRecipes = Array.isArray(recipes) ? recipes : [];
  overviewCurrentPage = 1;
  renderOverviewPage();
}

function dropdown(options, sel, placeholder = 'Selecteer'){
  const selectedValues = extractSelectedOptions(options, sel);
  return `<select class="overview-multi-select" data-placeholder="${placeholder}" multiple>${options.map(o=>`<option${selectedValues.includes(o)?' selected':''}>${o}</option>`).join('')}</select>`;
}

function onUpdateRecipe(e){
  if (!ensureLoggedInOrNotify()) return;
  const row = e.target.closest('tr');
  const id  = row.dataset.id;
  const dishSelect = row.cells[3].querySelector('select');
  const catSelect = row.cells[4].querySelector('select');
  const mealSelect = row.cells[5].querySelector('select');
  const timeSelect = row.cells[6].querySelector('select');
  const urlCell = row.cells[2];
  const ownLink = urlCell.querySelector('a')?.getAttribute('href') || '';
  const data = {
    title:         row.cells[1].innerText.trim(),
    url:           ownLink || urlCell.innerText.trim(),
    dish_type:     getSelectedValues(dishSelect),
    meal_category: getSelectedValues(catSelect),
    meal_type:     getSelectedValues(mealSelect),
    time_required: getSelectedValues(timeSelect),
    calories:      row.cells[7].querySelector('.calories-field').value.trim() || null
  };

  fetch(`${API_BASE}/api/recipes/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(withActiveDatabaseBody(data))
  })
    .then(()=>showRecipeAddedToast('Recept bijgewerkt!'))
    .catch(console.error);
}

async function onDeleteRecipe(e){
  const trigger = e.target.closest('tr');
  const confirmed = await openConfirmModal({
    title: 'Recept verwijderen?',
    message: 'Weet je zeker dat je dit recept wilt verwijderen? Dit kan niet ongedaan worden gemaakt.',
    confirmLabel: 'Verwijderen',
    danger: true
  });
  if (!confirmed) return;
  if (!ensureLoggedInOrNotify()) return;
  const id = trigger.dataset.id;
  const params = new URLSearchParams();
  appendActiveDatabaseParam(params);
  fetch(`${API_BASE}/api/recipes/${id}?${params.toString()}`, {
    method:'DELETE',
    headers: authHeaders()
  })
    .then(fetchAllRecipes)
    .catch(console.error);
}

/* ========= AUTH ========== */
const msgBox       = document.getElementById('authMessage');
const loginPane    = document.getElementById('loginPane');
const registerPane = document.getElementById('registerPane');
const forgotPane   = document.getElementById('forgotPane');
const resetPane    = document.getElementById('resetPane');
const loggedInPane = document.getElementById('loggedInPane');
const logoutBtn    = document.getElementById('logoutBtn');
const authStatusBadge = document.getElementById('authStatusBadge');
const authModal    = document.getElementById('authModal');
const loginText    = document.querySelector('.login-text');

function setSubmitLoading(formId, isLoading, loadingText) {
  const form = document.getElementById(formId);
  const submitBtn = form?.querySelector('button[type="submit"]');
  if (!submitBtn) return;

  if (!submitBtn.dataset.defaultText) {
    submitBtn.dataset.defaultText = submitBtn.textContent.trim();
  }

  submitBtn.disabled = isLoading;
  submitBtn.classList.toggle('is-loading', isLoading);
  submitBtn.textContent = isLoading
    ? loadingText
    : submitBtn.dataset.defaultText;
}

function setAuthPane(targetPane) {
  [loggedInPane, loginPane, registerPane, forgotPane, resetPane].forEach(p => {
    if (!p) return;
    if (p === loggedInPane) p.style.display = 'none';
    p.classList.remove('active');
  });

  if (targetPane === loggedInPane) {
    loggedInPane.style.display = 'block';
    return;
  }
  if (targetPane) targetPane.classList.add('active');
}

function showMsg(txt, ok=true){
  msgBox.textContent = txt;
  msgBox.classList.toggle('success', ok);
  msgBox.classList.toggle('error',   !ok);
}

function updateAuthUI(){
  const loggedIn = !!getValidToken();
  msgBox.textContent = '';
  msgBox.classList.remove('success','error');

  // Het personage-icoon is een eigen SVG (<img>) met vaste maatvoering via
  // .topbar-icon-img; hier stond nog een Font Awesome-className uit de tijd dat
  // het een <i> was, die die klasse er juist af sloopte.
  if (loginText) loginText.textContent = loggedIn ? 'Ingelogd' : 'Inloggen';
  if (authStatusBadge) {
    authStatusBadge.classList.toggle('is-logged-in', loggedIn);
    authStatusBadge.innerHTML = loggedIn
      ? '<i class="fas fa-check"></i>'
      : '<i class="fas fa-times"></i>';
  }

  if (loggedIn){
    const databasesLoaded = loadAccessibleDatabases();
    databasesLoaded
      .then(async () => {
        await ensureRecipeNotesLoaded(true);
        refreshDatabaseDrivenViews();
        return maybeStartRecipeSwipeOnboarding();
      })
      .catch(() => {});
    // Pas na het laden van de databases, zodat het ophalen weet in welke
    // database het moet kijken. Ook als dat laden mislukt: de geplakte links
    // mogen dan niet zomaar verdwijnen.
    databasesLoaded.catch(() => {}).then(restorePendingRecipeDraft);
    setAuthPane(loggedInPane);
  } else {
    clearRecipeNotesCache();
    recipeSwipeOnboardingCheckedForUserId = null;
    recipeSwipeOnboardingMarkedDone = false;
    hideModal(recipeSwipeModal);
    localStorage.removeItem('activeDatabaseOwnerId');
    if (databaseMenuBtn) databaseMenuBtn.classList.add('hidden');
    if (mobileDatabaseMenuBtn) mobileDatabaseMenuBtn.classList.add('hidden');
    if (shoppingListMenuBtn) shoppingListMenuBtn.classList.add('hidden');
    if (mobileShoppingListMenuBtn) mobileShoppingListMenuBtn.classList.add('hidden');
    if (databaseModal) hideModal(databaseModal);
    if (sharePanel) sharePanel.classList.add('hidden');
    clearShoppingListCache();
    setAuthPane(pendingResetToken ? resetPane : loginPane);
  }
}

/* — Uitloggen — */
logoutBtn.addEventListener('click', () => {
  localStorage.removeItem('token');
  localStorage.removeItem('activeDatabaseOwnerId');
  resetForms();
  updateAuthUI();
  hideModal(authModal);
  fetchAllRecipes();
  resultDiv.innerHTML = '';
});

/* — Registreren — */
document.getElementById('register-form').addEventListener('submit', async e => {
  e.preventDefault();
  const email    = document.getElementById('register-email').value;
  const password = document.getElementById('register-password').value;
  const consent  = document.getElementById('register-consent');
  if (consent && !consent.checked) {
    showMsg('Je moet akkoord gaan met de privacyvoorwaarden.', false);
    return;
  }
  setSubmitLoading('register-form', true, 'Registreren...');

  try {
    const res  = await fetch(`${API_BASE}/api/register`, {
      method:'POST',
      headers:{ 'Content-Type':'application/json' },
      body: JSON.stringify({ email,password })
    });
    const data = await res.json();
    showMsg(data.error || data.message || 'Registratie mislukt.', res.ok && !data.error);
  } catch (err) {
    console.error(err);
    showMsg('Server niet bereikbaar.', false);
  } finally {
    setSubmitLoading('register-form', false, 'Registreren...');
  }
});

/* — Inloggen — */
document.getElementById('login-form').addEventListener('submit', async e => {
  e.preventDefault();

  const email    = document.getElementById('login-email').value;
  const password = document.getElementById('login-password').value;
  setSubmitLoading('login-form', true, 'Inloggen...');

  try {
    const res  = await fetch(`${API_BASE}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });
    const data = await res.json();

    if (res.ok && data.token) {
      localStorage.setItem('token', data.token);
      showMsg('Ingelogd!', true);
      resetForms();
      updateAuthUI();
      hideModal(authModal);
    } else {
      showMsg(data.error || data.message || 'Inloggen mislukt.', false);
    }
  } catch (err) {
    console.error(err);
    showMsg('Server niet bereikbaar.', false);
  } finally {
    setSubmitLoading('login-form', false, 'Inloggen...');
  }
});

/* ========= INLOGGEN MET GOOGLE ========= */
// De knop verschijnt alleen als de server een GOOGLE_CLIENT_ID heeft; zonder
// die instelling wordt het script van Google ook niet geladen.
async function initGoogleSignIn() {
  let config;
  try {
    const res = await fetch(`${API_BASE}/api/auth/google/config`);
    config = await res.json();
  } catch (_err) {
    return;
  }
  if (!config?.enabled || !config.clientId) return;

  try {
    await loadGoogleIdentityScript();
  } catch (_err) {
    return;
  }
  if (!window.google?.accounts?.id) return;

  window.google.accounts.id.initialize({
    client_id: config.clientId,
    callback: onGoogleCredential
  });

  document.querySelectorAll('.google-signin-slot').forEach(slot => {
    window.google.accounts.id.renderButton(slot, {
      theme: 'outline',
      size: 'large',
      shape: 'pill',
      text: slot.id === 'googleRegisterBtn' ? 'signup_with' : 'signin_with',
      locale: 'nl',
      width: 280
    });
  });
  document.querySelectorAll('.google-auth-block').forEach(el => el.classList.remove('hidden'));
}

function loadGoogleIdentityScript() {
  if (window.google?.accounts?.id) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = resolve;
    script.onerror = () => reject(new Error('Google-script kon niet geladen worden.'));
    document.head.appendChild(script);
  });
}

async function onGoogleCredential(response) {
  const credential = response?.credential;
  if (!credential) {
    showMsg('Google gaf geen inloggegevens terug.', false);
    return;
  }

  try {
    const res = await fetch(`${API_BASE}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential })
    });
    const data = await res.json().catch(() => ({}));

    if (res.ok && data.token) {
      localStorage.setItem('token', data.token);
      showMsg(data.isNew ? 'Account aangemaakt. Welkom!' : 'Ingelogd!', true);
      resetForms();
      updateAuthUI();
      hideModal(authModal);
    } else {
      showMsg(data.error || 'Inloggen met Google mislukt.', false);
    }
  } catch (err) {
    console.error(err);
    showMsg('Server niet bereikbaar.', false);
  }
}

initGoogleSignIn();

/* — Wachtwoord reset aanvragen — */
document.getElementById('forgot-form')?.addEventListener('submit', async e => {
  e.preventDefault();
  const email = document.getElementById('forgot-email').value.trim();
  if (!email) return;

  try {
    const res = await fetch(`${API_BASE}/api/password-reset/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email })
    });
    const data = await res.json();
    showMsg(data.error || data.message || 'Kon resetlink niet versturen.', res.ok && !data.error);
    if (res.ok) {
      setAuthPane(loginPane);
      document.getElementById('login-email').value = email;
    }
  } catch (err) {
    console.error(err);
    showMsg('Server niet bereikbaar.', false);
  }
});

/* — Nieuw wachtwoord instellen — */
document.getElementById('reset-form')?.addEventListener('submit', async e => {
  e.preventDefault();
  const password = document.getElementById('reset-password').value;
  if (!pendingResetToken) {
    showMsg('Resetlink ontbreekt of is verlopen. Vraag opnieuw een reset aan.', false);
    setAuthPane(forgotPane);
    return;
  }

  try {
    const res = await fetch(`${API_BASE}/api/password-reset/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: pendingResetToken, password })
    });
    const data = await res.json();
    showMsg(data.error || data.message || 'Reset mislukt.', res.ok && !data.error);
    if (res.ok) {
      pendingResetToken = null;
      try { sessionStorage.removeItem('pendingResetToken'); } catch (_err) { /* niets */ }
      setAuthPane(loginPane);
    }
  } catch (err) {
    console.error(err);
    showMsg('Server niet bereikbaar.', false);
  }
});

/* ========= MODAL OPEN / CLOSE ========= */
const authBtn   = document.getElementById('authBtn');
const closeAuth = document.getElementById('closeAuth');

authBtn.addEventListener('click', () => { 
  resetForms(); 
  updateAuthUI();
  authModal.classList.remove('hidden'); 
});

closeAuth.addEventListener('click', () => hideModal(authModal));
window.addEventListener('click', e => { if (e.target === authModal) hideModal(authModal); });

/* Banner-CTA bij demo-data opent direct de registratie. Staat de banner in de
   random-receptenkaart, dan sluiten we die kaart eerst zodat je meteen de
   registratiekaart ziet i.p.v. de receptenkaart die eroverheen blijft staan. */
function openAuthModalAt(pane) {
  if (randomRecipeModal && !randomRecipeModal.classList.contains('hidden')) {
    closeRandomRecipeModalPanel();
  }
  resetForms();
  updateAuthUI();
  setAuthPane(pane);
  authModal.classList.remove('hidden');
}

document.addEventListener('click', (e) => {
  const registerCta = e.target.closest('[data-guest-register]');
  const loginCta = e.target.closest('[data-guest-login]');
  if (!registerCta && !loginCta) return;
  e.preventDefault();
  openAuthModalAt(registerCta ? registerPane : loginPane);
});

/* CTA onder stappen: "Ik wil beginnen!" opent de login/registratie */
const startNow = document.getElementById('startNow');
if (startNow) {
  startNow.addEventListener('click', (e) => {
    e.preventDefault();
    if (getValidToken()) {
      const chooseTab = document.querySelector('.nav-tabs a[href="#kiesRecept"]');
      if (chooseTab) chooseTab.click();
      window.location.hash = 'kiesRecept';
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    resetForms();
    updateAuthUI();
    authModal.classList.remove('hidden');
  });
}

/* ========= GHOST-LINKS SWITCH ========= */
document.querySelectorAll('.ghost-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.target;
    if (target === 'loginPane') setAuthPane(loginPane);
    if (target === 'registerPane') setAuthPane(registerPane);
    if (target === 'forgotPane') setAuthPane(forgotPane);
    if (target === 'resetPane') setAuthPane(resetPane);
    msgBox.textContent = '';
    msgBox.classList.remove('success', 'error');
  });
});

/* ========= HOE WERKT HET — SLIDER ========= */
function initHowItWorksSlider() {
  const track = document.getElementById('hiwTrack');
  const dotsWrap = document.getElementById('hiwDots');
  const prevBtn = document.getElementById('hiwPrev');
  const nextBtn = document.getElementById('hiwNext');
  if (!track || !dotsWrap) return;

  const viewport = track.parentElement;
  const slides = Array.from(track.children);
  if (slides.length === 0) return;

  let current = 0;

  function applyWidths() {
    // Slidebreedte komt uit CSS (flex: 0 0 100%), dus altijd gelijk aan de
    // viewport. Hier alleen de kaarten op gelijke hoogte zetten.
    const cards = slides.map(s => s.querySelector('.hiw-card'));
    cards.forEach(c => { if (c) c.style.height = ''; });
    const maxH = Math.max(...cards.map(c => c ? c.offsetHeight : 0));
    if (maxH > 0) cards.forEach(c => { if (c) c.style.height = maxH + 'px'; });
  }

  // Bouw de dots
  dotsWrap.innerHTML = '';
  const dots = slides.map((_, i) => {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'hiw-dot';
    dot.setAttribute('aria-label', `Ga naar stap ${i + 1}`);
    dot.addEventListener('click', () => goTo(i));
    dotsWrap.appendChild(dot);
    return dot;
  });

  // Alleen de markering bijwerken; het scrollen zelf gebeurt door de browser.
  function setActive(index) {
    current = Math.max(0, Math.min(slides.length - 1, index));
    dots.forEach((dot, i) => dot.classList.toggle('active', i === current));
    if (prevBtn) prevBtn.disabled = current === 0;
    if (nextBtn) nextBtn.disabled = current === slides.length - 1;
  }

  function goTo(index, smooth = true) {
    const target = Math.max(0, Math.min(slides.length - 1, index));
    viewport.scrollTo({
      left: target * viewport.clientWidth,
      behavior: smooth ? 'smooth' : 'auto'
    });
    setActive(target);
  }

  prevBtn?.addEventListener('click', () => goTo(current - 1));
  nextBtn?.addEventListener('click', () => goTo(current + 1));

  // Swipen laat de browser scrollen; hier volgen alleen de dots de positie.
  let scrollFrame = null;
  viewport.addEventListener('scroll', () => {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = null;
      const width = viewport.clientWidth;
      if (width > 0) setActive(Math.round(viewport.scrollLeft / width));
    });
  }, { passive: true });

  window.addEventListener('resize', () => { applyWidths(); goTo(current, false); });

  requestAnimationFrame(() => { applyWidths(); goTo(0, false); });
}
initHowItWorksSlider();

/* ========= INIT ========= */
updateAuthUI();
if (pendingResetToken && !getValidToken()) {
  authModal.classList.remove('hidden');
  setAuthPane(resetPane);
  showMsg('Kies een nieuw wachtwoord om verder te gaan.', true);
}
fetchAllRecipes(); // laad direct het overzicht bij paginalaad

/* — Koppelcode voor Thuisbasis — */
(() => {
  const btn = document.getElementById('integrationTokenBtn');
  const out = document.getElementById('integrationTokenOut');
  const code = document.getElementById('integrationTokenCode');
  const copy = document.getElementById('integrationTokenCopy');
  if (!btn || !out || !code || !copy) return;

  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = 'Even geduld...';
    try {
      const res = await fetch(`${API_BASE}/api/integrations/tokens`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify(withActiveDatabaseBody({ label: 'Thuisbasis' }))
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token) throw new Error(data.error || 'Kon geen koppelcode maken.');
      code.textContent = data.token;
      out.classList.remove('hidden');
      btn.textContent = 'Nieuwe code maken';
    } catch (err) {
      btn.textContent = 'Maak koppelcode';
      alert(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(code.textContent);
      copy.textContent = 'Gekopieerd';
      setTimeout(() => { copy.textContent = 'Kopieer'; }, 2000);
    } catch (_err) {
      const range = document.createRange();
      range.selectNodeContents(code);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }
  });
})();
