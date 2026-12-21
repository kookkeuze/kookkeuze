// database.js - PostgreSQL versie (met e-mailverificatie velden)
const { Pool } = require('pg');

// Database connection configuratie
const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgresql://localhost:5432/recipes',
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
});

// Test database connection
pool.query('SELECT NOW()', (err, res) => {
  if (err) {
    console.error('❌ Database connection error:', err);
    console.error('DATABASE_URL:', process.env.DATABASE_URL ? 'Set' : 'Not set');
    console.error('💡 Voor lokale ontwikkeling, stel DATABASE_URL in of gebruik een lokale PostgreSQL database');
  } else {
    console.log('✅ Verbonden met PostgreSQL database.');
  }
});

// Database tabellen aanmaken
async function initializeDatabase() {
  try {
    console.log('🔧 Initializing database tables...');
    
    // Users tabel
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        email VARCHAR(255) UNIQUE NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Users table created/verified');

    // 🔁 Nieuwe/ontbrekende kolommen voor e-mailverificatie + index
    await pool.query(`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS is_verified BOOLEAN DEFAULT FALSE,
        ADD COLUMN IF NOT EXISTS verification_token TEXT,
        ADD COLUMN IF NOT EXISTS token_expires TIMESTAMP,
        ADD COLUMN IF NOT EXISTS reset_token TEXT,
        ADD COLUMN IF NOT EXISTS reset_token_expires TIMESTAMP,
        ADD COLUMN IF NOT EXISTS recipe_pack_onboarding_seen BOOLEAN DEFAULT FALSE,
        ADD COLUMN IF NOT EXISTS google_sub VARCHAR(255),
        ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ
    `);
    // Wie via Google inlogt heeft geen wachtwoord, dus password_hash mag leeg.
    await pool.query(`ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL`);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_users_verification_token
      ON users (verification_token)
    `);
    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub
      ON users (google_sub) WHERE google_sub IS NOT NULL
    `);
    // getUserByEmail zoekt op LOWER(email).
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_users_email_lower
      ON users (LOWER(email))
    `);
    console.log('✅ Email verification columns/index ensured');

    // Recipes tabel
    await pool.query(`
      CREATE TABLE IF NOT EXISTS recipes (
        id SERIAL PRIMARY KEY,
        title VARCHAR(255) NOT NULL,
        url TEXT NOT NULL,
        dish_type VARCHAR(100),
        meal_type VARCHAR(100),
        time_required VARCHAR(100),
        meal_category VARCHAR(100),
        calories INTEGER,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Recipes table created/verified');

    await pool.query(`
      ALTER TABLE recipes
        ALTER COLUMN dish_type TYPE TEXT,
        ALTER COLUMN meal_type TYPE TEXT,
        ALTER COLUMN time_required TYPE TEXT,
        ALTER COLUMN meal_category TYPE TEXT
    `);
    console.log('✅ Recipe category columns converted to TEXT');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS meal_plans (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        week_start DATE NOT NULL,
        day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 1 AND 7),
        meal_slot VARCHAR(20) NOT NULL CHECK (meal_slot IN ('breakfast', 'lunch', 'snack', 'dinner')),
        recipe_id INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (user_id, week_start, day_of_week, meal_slot)
      )
    `);
    await pool.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1
          FROM pg_constraint
          WHERE conname = 'meal_plans_meal_slot_check'
        ) THEN
          ALTER TABLE meal_plans
            DROP CONSTRAINT meal_plans_meal_slot_check;
        END IF;
        ALTER TABLE meal_plans
          ADD CONSTRAINT meal_plans_meal_slot_check
          CHECK (meal_slot IN ('breakfast', 'lunch', 'snack', 'dinner'));
      END $$;
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_meal_plans_user_week
      ON meal_plans (user_id, week_start)
    `);
    console.log('✅ Meal plans table created/verified');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS recipe_databases (
        id SERIAL PRIMARY KEY,
        owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name VARCHAR(255) NOT NULL,
        is_personal BOOLEAN NOT NULL DEFAULT FALSE,
        is_default_shared BOOLEAN NOT NULL DEFAULT FALSE,
        legacy_seed_cleaned BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_recipe_databases_personal_owner
      ON recipe_databases (owner_user_id)
      WHERE is_personal = TRUE
    `);
    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_recipe_databases_default_shared_owner
      ON recipe_databases (owner_user_id)
      WHERE is_default_shared = TRUE
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS database_members (
        id SERIAL PRIMARY KEY,
        database_id INTEGER NOT NULL REFERENCES recipe_databases(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role VARCHAR(20) NOT NULL DEFAULT 'member'
          CHECK (role IN ('admin', 'member')),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (database_id, user_id)
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_database_members_user
      ON database_members (user_id)
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS database_invites (
        id SERIAL PRIMARY KEY,
        database_id INTEGER NOT NULL REFERENCES recipe_databases(id) ON DELETE CASCADE,
        invited_email VARCHAR(255) NOT NULL,
        invited_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status VARCHAR(20) NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'accepted', 'revoked')),
        accepted_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        accepted_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_database_invites_db_status
      ON database_invites (database_id, status)
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_database_invites_email
      ON database_invites (LOWER(invited_email))
    `);

    await pool.query(`
      ALTER TABLE recipe_databases
      ADD COLUMN IF NOT EXISTS legacy_seed_cleaned BOOLEAN NOT NULL DEFAULT FALSE
    `);

    await pool.query(`
      INSERT INTO recipe_databases (owner_user_id, name, is_personal)
      SELECT u.id, 'Mijn persoonlijke kookboek', TRUE
      FROM users u
      WHERE NOT EXISTS (
        SELECT 1
        FROM recipe_databases rd
        WHERE rd.owner_user_id = u.id
          AND rd.is_personal = TRUE
      )
    `);
    await pool.query(`
      INSERT INTO database_members (database_id, user_id, role)
      SELECT rd.id, rd.owner_user_id, 'admin'
      FROM recipe_databases rd
      WHERE rd.is_personal = TRUE
      ON CONFLICT (database_id, user_id) DO NOTHING
    `);

    await pool.query(`
      ALTER TABLE recipes
        ADD COLUMN IF NOT EXISTS database_id INTEGER REFERENCES recipe_databases(id) ON DELETE CASCADE
    `);
    await pool.query(`
      ALTER TABLE meal_plans
        ADD COLUMN IF NOT EXISTS database_id INTEGER REFERENCES recipe_databases(id) ON DELETE CASCADE
    `);

    await pool.query(`
      UPDATE recipes r
      SET database_id = rd.id
      FROM recipe_databases rd
      WHERE r.database_id IS NULL
        AND rd.owner_user_id = r.user_id
        AND rd.is_personal = TRUE
    `);
    await pool.query(`
      UPDATE meal_plans mp
      SET database_id = rd.id
      FROM recipe_databases rd
      WHERE mp.database_id IS NULL
        AND rd.owner_user_id = mp.user_id
        AND rd.is_personal = TRUE
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_recipes_database_id
      ON recipes (database_id)
    `);

    // Eigen recepten: recepten die de gebruiker zelf op Kookkeuze schrijft in
    // plaats van een link naar een externe site. Ze staan in dezelfde tabel,
    // zodat filteren, weekmenu en notities er zonder aanpassing mee werken.
    await pool.query(`
      ALTER TABLE recipes
        ADD COLUMN IF NOT EXISTS is_own_recipe BOOLEAN NOT NULL DEFAULT FALSE,
        ADD COLUMN IF NOT EXISTS ingredients TEXT,
        ADD COLUMN IF NOT EXISTS instructions TEXT,
        ADD COLUMN IF NOT EXISTS servings INTEGER,
        ADD COLUMN IF NOT EXISTS prep_minutes INTEGER,
        ADD COLUMN IF NOT EXISTS source_note TEXT,
        ADD COLUMN IF NOT EXISTS photo_updated_at TIMESTAMP
    `);
    console.log('\u2705 Own recipe columns created/verified');

    // De foto staat bewust in een eigen tabel: getRecipes doet SELECT *, en die
    // zou anders bij elke lijstweergave alle afbeeldingsbytes meeslepen.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS recipe_photos (
        recipe_id INTEGER PRIMARY KEY REFERENCES recipes(id) ON DELETE CASCADE,
        mime_type TEXT NOT NULL,
        data BYTEA NOT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('\u2705 Recipe photos table created/verified');
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_meal_plans_database_week
      ON meal_plans (database_id, week_start)
    `);
    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_meal_plans_database_slot
      ON meal_plans (database_id, week_start, day_of_week, meal_slot)
    `);
    await pool.query(`
      ALTER TABLE meal_plans
      DROP CONSTRAINT IF EXISTS meal_plans_user_id_week_start_day_of_week_meal_slot_key
    `);

    // Eenmalige opschoning: oude gedeelde databases die ooit met persoonlijke recepten zijn voorgevuld.
    // We verwijderen alleen recepten die ook in de persoonlijke database van dezelfde eigenaar staan (zelfde URL).
    await pool.query(`
      DELETE FROM recipes shared_recipe
      USING recipe_databases shared_db,
            recipe_databases personal_db,
            recipes personal_recipe
      WHERE shared_recipe.database_id = shared_db.id
        AND shared_db.is_default_shared = TRUE
        AND shared_db.legacy_seed_cleaned = FALSE
        AND personal_db.owner_user_id = shared_db.owner_user_id
        AND personal_db.is_personal = TRUE
        AND personal_recipe.database_id = personal_db.id
        AND LOWER(shared_recipe.url) = LOWER(personal_recipe.url)
    `);
    await pool.query(`
      UPDATE recipe_databases
      SET legacy_seed_cleaned = TRUE
      WHERE is_default_shared = TRUE
        AND legacy_seed_cleaned = FALSE
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS shared_database_access (
        id SERIAL PRIMARY KEY,
        owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        member_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (owner_user_id, member_user_id),
        CHECK (owner_user_id <> member_user_id)
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_shared_database_access_member
      ON shared_database_access (member_user_id)
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS shared_database_invites (
        id SERIAL PRIMARY KEY,
        owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        invite_email VARCHAR(255) NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'accepted', 'revoked')),
        accepted_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        accepted_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_shared_database_invites_owner
      ON shared_database_invites (owner_user_id, status)
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_shared_database_invites_email
      ON shared_database_invites (LOWER(invite_email))
    `);
    console.log('✅ Shared database tables created/verified');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS recipe_notes (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        database_id INTEGER NOT NULL REFERENCES recipe_databases(id) ON DELETE CASCADE,
        recipe_id INTEGER REFERENCES recipes(id) ON DELETE CASCADE,
        recipe_url TEXT,
        recipe_key TEXT NOT NULL,
        note_text TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (user_id, database_id, recipe_key)
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_recipe_notes_lookup
      ON recipe_notes (user_id, database_id, updated_at DESC)
    `);
    console.log('✅ Recipe notes table created/verified');

    // Boodschappenlijst hangt bewust aan de database en niet aan de gebruiker:
    // in een gezamenlijke database zien alle leden dezelfde lijst.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS shopping_list_items (
        id SERIAL PRIMARY KEY,
        database_id INTEGER NOT NULL REFERENCES recipe_databases(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        name_key TEXT NOT NULL,
        source_title TEXT,
        is_checked BOOLEAN NOT NULL DEFAULT FALSE,
        added_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (database_id, name_key)
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_shopping_list_items_lookup
      ON shopping_list_items (database_id, is_checked, created_at)
    `);
    console.log('✅ Shopping list table created/verified');

    // Koppelcodes voor andere apps (zoals Thuisbasis). Alleen de hash staat
    // in de database; een code geeft uitsluitend toegang tot de boodschappenlijst
    // van één kookboek.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS integration_tokens (
        id SERIAL PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        database_id INTEGER NOT NULL REFERENCES recipe_databases(id) ON DELETE CASCADE,
        label TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        last_used_at TIMESTAMP
      )
    `);
    console.log('✅ Integration tokens table created/verified');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS crawler_index (
        id SERIAL PRIMARY KEY,
        key VARCHAR(50) NOT NULL UNIQUE,
        data JSONB NOT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Crawler index table created/verified');

    // Check if tables have data
    const userCount = await pool.query('SELECT COUNT(*) FROM users');
    const recipeCount = await pool.query('SELECT COUNT(*) FROM recipes');
    console.log(`📊 Database status: ${userCount.rows[0].count} users, ${recipeCount.rows[0].count} recipes`);

  } catch (err) {
    console.error('❌ Error initializing database:', err);
    console.error('Full error details:', err);
  }
}

// Initialize database tables (only if connection is available)
pool.query('SELECT NOW()', (err, res) => {
  if (err) {
    console.log('⚠️ Database not available for initialization, will initialize when needed');
  } else {
    initializeDatabase();
  }
});

/**
 * Interpreteer één calorieRange-waarde.
 * bijv. "Onder 300" => AND calories < 300
 * "Boven 1000" => AND calories > 1000
 */
function buildSingleCalorieExpression(range) {
  switch (range) {
    case 'Onder 100':
      return 'calories < 100';
    case 'Onder 200':
      return 'calories < 200';
    case 'Onder 300':
      return 'calories < 300';
    case 'Onder 400':
      return 'calories < 400';
    case 'Onder 500':
      return 'calories < 500';
    case 'Onder 600':
      return 'calories < 600';
    case 'Onder 700':
      return 'calories < 700';
    case 'Onder 800':
      return 'calories < 800';
    case 'Onder 900':
      return 'calories < 900';
    case 'Onder 1000':
      return 'calories < 1000';
    case 'Boven 1000':
      return 'calories > 1000';
    default:
      return '';
  }
}

function normalizeFilterArray(rawValue, placeholder) {
  const values = Array.isArray(rawValue) ? rawValue : [rawValue];
  return values
    .map(v => String(v || '').trim())
    .filter(v => v && v !== placeholder && v !== 'maak een keuze');
}

function toDisplayValue(rawValue) {
  if (typeof rawValue !== 'string') return rawValue;
  if (!rawValue.includes('||')) return rawValue;
  return rawValue
    .split('||')
    .map(v => v.trim())
    .filter(Boolean)
    .join(', ');
}

function normalizeRecipeNoteUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function buildRecipeNoteKey(recipeId, recipeUrl) {
  const safeId = Number(recipeId);
  if (Number.isInteger(safeId) && safeId > 0) {
    return `id:${safeId}`;
  }
  const safeUrl = normalizeRecipeNoteUrl(recipeUrl);
  return safeUrl ? `url:${safeUrl}` : '';
}

function getRecipes(filters, callback) {
  let query = 'SELECT * FROM recipes WHERE 1=1';
  const params = [];
  let paramIndex = 1;

  // Alleen recepten van de ingelogde gebruiker
  if (filters.user_id) {
    query += ` AND database_id = $${paramIndex}`;
    params.push(filters.user_id);
    paramIndex++;
  } else {
    console.log('⚠️ No database_id provided in filters!');
  }

  const dishTypes = normalizeFilterArray(filters.dish_type, 'Soort gerecht');
  if (dishTypes.length > 0) {
    query += ` AND EXISTS (
      SELECT 1
      FROM unnest(string_to_array(COALESCE(dish_type, ''), '||')) AS v(val)
      WHERE btrim(v.val) = ANY($${paramIndex}::text[])
    )`;
    params.push(dishTypes);
    paramIndex++;
  }

  const mealCategories = normalizeFilterArray(filters.meal_category, 'Menugang');
  if (mealCategories.length > 0) {
    query += ` AND EXISTS (
      SELECT 1
      FROM unnest(string_to_array(COALESCE(meal_category, ''), '||')) AS v(val)
      WHERE btrim(v.val) = ANY($${paramIndex}::text[])
    )`;
    params.push(mealCategories);
    paramIndex++;
  }

  const mealTypes = normalizeFilterArray(filters.meal_type, 'Doel gerecht');
  if (mealTypes.length > 0) {
    query += ` AND EXISTS (
      SELECT 1
      FROM unnest(string_to_array(COALESCE(meal_type, ''), '||')) AS v(val)
      WHERE btrim(v.val) = ANY($${paramIndex}::text[])
    )`;
    params.push(mealTypes);
    paramIndex++;
  }

  const timeRanges = normalizeFilterArray(filters.time_required, 'Tijd');
  if (timeRanges.length > 0) {
    query += ` AND EXISTS (
      SELECT 1
      FROM unnest(string_to_array(COALESCE(time_required, ''), '||')) AS v(val)
      WHERE btrim(v.val) = ANY($${paramIndex}::text[])
    )`;
    params.push(timeRanges);
    paramIndex++;
  }
  // Zoeken in titel
  if (filters.search) {
    query += ` AND title ILIKE $${paramIndex}`;
    params.push(`%${filters.search}%`);
    paramIndex++;
  }

  const calorieRanges = normalizeFilterArray(filters.calorieRange, 'Calorieën');
  if (calorieRanges.length > 0) {
    const calorieExpr = calorieRanges
      .map(buildSingleCalorieExpression)
      .filter(Boolean);
    if (calorieExpr.length > 0) {
      query += ` AND (${calorieExpr.join(' OR ')})`;
    }
  }

  pool.query(query, params, (err, result) => {
    if (err) {
      console.error('Fout in getRecipes:', err);
      return callback(err);
    }
    const formattedRows = result.rows.map(row => ({
      ...row,
      dish_type: toDisplayValue(row.dish_type),
      meal_category: toDisplayValue(row.meal_category),
      meal_type: toDisplayValue(row.meal_type),
      time_required: toDisplayValue(row.time_required)
    }));
    callback(null, formattedRows);
  });
}

function getRandomRecipe(filters, callback) {
  getRecipes(filters, (err, rows) => {
    if (err) return callback(err);
    if (!rows || rows.length === 0) return callback(null, null);

    const randomIndex = Math.floor(Math.random() * rows.length);
    callback(null, rows[randomIndex]);
  });
}

function addRecipe(recipe, callback) {
  const {
    title,
    url,
    dish_type,
    meal_type,
    time_required,
    meal_category,
    calories,
    user_id,
    database_id
  } = recipe;

  const query = `
    INSERT INTO recipes (title, url, dish_type, meal_type, time_required, meal_category, calories, user_id, database_id)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    RETURNING id
  `;

  pool.query(query, [title, url, dish_type, meal_type, time_required, meal_category, calories, user_id, database_id],
    (err, result) => {
      if (err) {
        console.error('Fout bij invoegen recept:', err);
        return callback(err);
      }
      callback(null, { id: result.rows[0].id });
    }
  );
}

// Eigen recept opslaan. De URL wijst naar onze eigen receptpagina, maar het
// id is pas na de insert bekend; daarom zetten we hem er in dezelfde query
// meteen achteraan op.
function addOwnRecipe(recipe, callback) {
  const {
    title,
    dish_type,
    meal_type,
    time_required,
    meal_category,
    calories,
    ingredients,
    instructions,
    servings,
    prep_minutes,
    source_note,
    user_id,
    database_id
  } = recipe;

  const query = `
    WITH nieuw_id AS (
      SELECT nextval(pg_get_serial_sequence('recipes', 'id')) AS id
    )
    INSERT INTO recipes (
      id, title, url, dish_type, meal_type, time_required, meal_category, calories,
      ingredients, instructions, servings, prep_minutes, source_note,
      is_own_recipe, user_id, database_id
    )
    SELECT
      nieuw_id.id, $1, '/recept/' || nieuw_id.id, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
      TRUE, $12, $13
    FROM nieuw_id
    RETURNING id, url
  `;

  pool.query(query, [
    title, dish_type, meal_type, time_required, meal_category, calories,
    ingredients, instructions, servings, prep_minutes, source_note,
    user_id, database_id
  ], (err, result) => {
    if (err) {
      console.error('Fout bij invoegen eigen recept:', err);
      return callback(err);
    }
    callback(null, result.rows[0] || null);
  });
}

function updateOwnRecipe(id, databaseId, recipe, callback) {
  const {
    title,
    dish_type,
    meal_type,
    time_required,
    meal_category,
    calories,
    ingredients,
    instructions,
    servings,
    prep_minutes,
    source_note
  } = recipe;

  const query = `
    UPDATE recipes
    SET title = $1, dish_type = $2, meal_type = $3, time_required = $4,
        meal_category = $5, calories = $6, ingredients = $7, instructions = $8,
        servings = $9, prep_minutes = $10, source_note = $11
    WHERE id = $12 AND database_id = $13 AND is_own_recipe = TRUE
    RETURNING id
  `;

  pool.query(query, [
    title, dish_type, meal_type, time_required, meal_category, calories,
    ingredients, instructions, servings, prep_minutes, source_note,
    id, databaseId
  ], (err, result) => {
    if (err) {
      console.error('Fout bij bijwerken eigen recept:', err);
      return callback(err);
    }
    callback(null, result.rows[0] || null);
  });
}

// Recept zonder database-filter ophalen; de aanroeper controleert daarna of de
// gebruiker toegang heeft tot de database waar het recept in staat.
function getRecipeById(recipeId, callback) {
  pool.query('SELECT * FROM recipes WHERE id = $1 LIMIT 1', [recipeId], (err, result) => {
    if (err) return callback(err);
    const row = result.rows[0] || null;
    if (!row) return callback(null, null);
    callback(null, {
      ...row,
      dish_type: toDisplayValue(row.dish_type),
      meal_category: toDisplayValue(row.meal_category),
      meal_type: toDisplayValue(row.meal_type),
      time_required: toDisplayValue(row.time_required)
    });
  });
}

function setRecipePhoto(recipeId, mimeType, data, callback) {
  const query = `
    INSERT INTO recipe_photos (recipe_id, mime_type, data, updated_at)
    VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
    ON CONFLICT (recipe_id) DO UPDATE
      SET mime_type = EXCLUDED.mime_type,
          data = EXCLUDED.data,
          updated_at = CURRENT_TIMESTAMP
  `;
  pool.query(query, [recipeId, mimeType, data], err => {
    if (err) {
      console.error('Fout bij opslaan receptfoto:', err);
      return callback(err);
    }
    pool.query('UPDATE recipes SET photo_updated_at = CURRENT_TIMESTAMP WHERE id = $1', [recipeId], callback);
  });
}

function getRecipePhoto(recipeId, callback) {
  pool.query('SELECT mime_type, data FROM recipe_photos WHERE recipe_id = $1', [recipeId], (err, result) => {
    if (err) return callback(err);
    callback(null, result.rows[0] || null);
  });
}

function deleteRecipePhoto(recipeId, callback) {
  pool.query('DELETE FROM recipe_photos WHERE recipe_id = $1', [recipeId], err => {
    if (err) return callback(err);
    pool.query('UPDATE recipes SET photo_updated_at = NULL WHERE id = $1', [recipeId], callback);
  });
}

// Staat deze link al in het kookboek? Als gewone link (url) of als bron van
// een overgenomen recept (source_note). Geeft het id terug, of null.
function findRecipeIdByLink(databaseId, link, callback) {
  const query = `
    SELECT id
    FROM recipes
    WHERE database_id = $1
      AND LOWER(REGEXP_REPLACE(COALESCE($2, ''), '/+$', '')) IN (
        LOWER(REGEXP_REPLACE(COALESCE(url, ''), '/+$', '')),
        LOWER(REGEXP_REPLACE(COALESCE(source_note, ''), '/+$', ''))
      )
    LIMIT 1
  `;
  pool.query(query, [databaseId, link], (err, result) => {
    if (err) return callback(err);
    callback(null, result.rows[0]?.id || null);
  });
}

// De recepten in een kookboek die nog een gewone link naar een andere site zijn.
function listLinkRecipesForDatabase(databaseId, callback) {
  const query = `
    SELECT id, title, url
    FROM recipes
    WHERE database_id = $1
      AND is_own_recipe = FALSE
      AND url ~* '^https?://'
    ORDER BY id
  `;
  pool.query(query, [databaseId], (err, result) => {
    if (err) return callback(err);
    callback(null, result.rows);
  });
}

// Maakt van een linkrecept op zijn plek een eigen recept. Het id blijft
// hetzelfde, dus weekmenu en notities blijven eraan hangen; de oude link gaat
// naar source_note, zodat hij als bron zichtbaar blijft en terug te zetten is.
// Titel en categorieën blijven zoals de gebruiker ze had.
function convertLinkRecipeToOwn(recipeId, databaseId, content, callback) {
  const query = `
    UPDATE recipes
    SET source_note = url,
        url = '/recept/' || id,
        is_own_recipe = TRUE,
        ingredients = $3,
        instructions = $4,
        servings = $5,
        prep_minutes = $6
    WHERE id = $1 AND database_id = $2 AND is_own_recipe = FALSE
    RETURNING id
  `;
  pool.query(query, [
    recipeId, databaseId,
    content.ingredients, content.instructions, content.servings, content.prep_minutes
  ], (err, result) => {
    if (err) {
      console.error('Fout bij omzetten linkrecept:', err);
      return callback(err);
    }
    callback(null, result.rows[0] || null);
  });
}

function upsertExternalRecipeToDatabase(recipe, callback) {
  const {
    title,
    url,
    dish_type,
    meal_type,
    time_required,
    meal_category,
    calories,
    user_id,
    database_id
  } = recipe;

  const query = `
    WITH existing AS (
      SELECT id
      FROM recipes
      WHERE database_id = $9
        AND LOWER(REGEXP_REPLACE(COALESCE($2, ''), '/+$', '')) IN (
          LOWER(REGEXP_REPLACE(COALESCE(url, ''), '/+$', '')),
          -- Een overgenomen recept heeft een eigen adres; de originele link
          -- staat dan als bron.
          LOWER(REGEXP_REPLACE(COALESCE(source_note, ''), '/+$', ''))
        )
      LIMIT 1
    ),
    inserted AS (
      INSERT INTO recipes (title, url, dish_type, meal_type, time_required, meal_category, calories, user_id, database_id)
      SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9
      WHERE NOT EXISTS (SELECT 1 FROM existing)
      RETURNING id
    )
    SELECT
      COALESCE((SELECT id FROM inserted), (SELECT id FROM existing)) AS id,
      EXISTS (SELECT 1 FROM existing) AS already_exists
  `;

  pool.query(query, [title, url, dish_type, meal_type, time_required, meal_category, calories, user_id, database_id], (err, result) => {
    if (err) {
      console.error('Fout bij upserten extern recept:', err);
      return callback(err);
    }
    callback(null, result.rows[0] || null);
  });
}

function updateRecipe(id, updatedData, callback) {
  const {
    title,
    url,
    dish_type,
    meal_type,
    time_required,
    meal_category,
    calories,
    database_id
  } = updatedData;

  const query = `
    UPDATE recipes
    SET title = $1, url = $2, dish_type = $3, meal_type = $4, time_required = $5, meal_category = $6, calories = $7
    WHERE id = $8 AND database_id = $9
  `;
  pool.query(query, [
    title,
    url,
    dish_type,
    meal_type,
    time_required,
    meal_category,
    calories,
    id,
    database_id
  ], (err) => {
    if (err) {
      console.error('Fout bij updaten recept:', err);
      return callback(err);
    }
    callback(null);
  });
}

function deleteRecipe(id, databaseId, callback) {
  const query = 'DELETE FROM recipes WHERE id = $1 AND database_id = $2';
  pool.query(query, [id, databaseId], (err) => {
    if (err) {
      console.error('Fout bij verwijderen recept:', err);
      return callback(err);
    }
    callback(null);
  });
}

function getRecipeByIdForOwner(recipeId, databaseId, callback) {
  const query = `
    SELECT * FROM recipes
    WHERE id = $1 AND database_id = $2
    LIMIT 1
  `;
  pool.query(query, [recipeId, databaseId], (err, result) => {
    if (err) return callback(err);
    const row = result.rows[0] || null;
    if (!row) return callback(null, null);
    callback(null, {
      ...row,
      dish_type: toDisplayValue(row.dish_type),
      meal_category: toDisplayValue(row.meal_category),
      meal_type: toDisplayValue(row.meal_type),
      time_required: toDisplayValue(row.time_required)
    });
  });
}

function importRecipeToUserDatabase(recipeId, sourceDatabaseId, targetDatabaseId, callback) {
  const query = `
    WITH source AS (
      SELECT id, title, url, dish_type, meal_type, time_required, meal_category, calories, user_id
      FROM recipes
      WHERE id = $1 AND database_id = $2
      LIMIT 1
    ),
    existing AS (
      SELECT t.id
      FROM recipes t
      JOIN source s ON LOWER(t.url) = LOWER(s.url)
      WHERE t.database_id = $3
      LIMIT 1
    ),
    inserted AS (
      INSERT INTO recipes (title, url, dish_type, meal_type, time_required, meal_category, calories, user_id, database_id)
      SELECT s.title, s.url, s.dish_type, s.meal_type, s.time_required, s.meal_category, s.calories, s.user_id, $3
      FROM source s
      WHERE NOT EXISTS (SELECT 1 FROM existing)
      RETURNING id
    )
    SELECT
      COALESCE((SELECT id FROM inserted), (SELECT id FROM existing)) AS id,
      EXISTS (SELECT 1 FROM source) AS source_found,
      EXISTS (SELECT 1 FROM existing) AS already_exists,
      (SELECT user_id FROM source) AS source_user_id
  `;
  pool.query(query, [recipeId, sourceDatabaseId, targetDatabaseId], (err, result) => {
    if (err) return callback(err);
    callback(null, result.rows[0] || null);
  });
}

function getMealPlanForWeek(filters, callback) {
  const { user_id, week_start } = filters;
  const query = `
    SELECT
      mp.week_start,
      mp.day_of_week,
      mp.meal_slot,
      mp.recipe_id,
      r.title,
      r.url,
      r.dish_type,
      r.meal_category,
      r.meal_type,
      r.time_required,
      r.calories
    FROM meal_plans mp
    JOIN recipes r
      ON r.id = mp.recipe_id
     AND r.database_id = mp.database_id
    WHERE mp.database_id = $1
      AND mp.week_start = $2
    ORDER BY mp.day_of_week, mp.meal_slot
  `;

  pool.query(query, [user_id, week_start], (err, result) => {
    if (err) {
      console.error('Fout bij ophalen weekmenu:', err);
      return callback(err);
    }
    const rows = result.rows.map(row => ({
      ...row,
      dish_type: toDisplayValue(row.dish_type),
      meal_category: toDisplayValue(row.meal_category),
      meal_type: toDisplayValue(row.meal_type),
      time_required: toDisplayValue(row.time_required)
    }));
    callback(null, rows);
  });
}

function upsertMealPlanEntry(entry, callback) {
  const { user_id, week_start, day_of_week, meal_slot, recipe_id } = entry;

  const query = `
    INSERT INTO meal_plans (user_id, database_id, week_start, day_of_week, meal_slot, recipe_id, updated_at)
    SELECT rd.owner_user_id, $1, $2, $3, $4, r.id, NOW()
    FROM recipe_databases rd
    JOIN recipes r ON r.database_id = rd.id
    WHERE rd.id = $1
      AND r.id = $5
    ON CONFLICT (database_id, week_start, day_of_week, meal_slot)
    DO UPDATE
      SET recipe_id = EXCLUDED.recipe_id,
          updated_at = NOW()
    RETURNING id
  `;

  pool.query(query, [user_id, week_start, day_of_week, meal_slot, recipe_id], (err, result) => {
    if (err) {
      console.error('Fout bij opslaan weekmenu-slot:', err);
      return callback(err);
    }
    if (!result.rows[0]) {
      return callback(new Error('Recept niet gevonden voor deze gebruiker.'));
    }
    callback(null, result.rows[0]);
  });
}

function deleteMealPlanEntry(entry, callback) {
  const { user_id, week_start, day_of_week, meal_slot } = entry;
  const query = `
    DELETE FROM meal_plans
    WHERE database_id = $1
      AND week_start = $2
      AND day_of_week = $3
      AND meal_slot = $4
  `;
  pool.query(query, [user_id, week_start, day_of_week, meal_slot], (err) => {
    if (err) {
      console.error('Fout bij verwijderen weekmenu-slot:', err);
      return callback(err);
    }
    callback(null);
  });
}

function listRecipeNotesForDatabase(entry, callback) {
  const { user_id, database_id } = entry;
  const query = `
    SELECT recipe_id, recipe_url, recipe_key, note_text
    FROM recipe_notes
    WHERE user_id = $1
      AND database_id = $2
    ORDER BY updated_at DESC
  `;
  pool.query(query, [user_id, database_id], (err, result) => {
    if (err) {
      console.error('Fout bij ophalen receptnotities:', err);
      return callback(err);
    }
    callback(null, result.rows || []);
  });
}

function upsertRecipeNote(entry, callback) {
  const { user_id, database_id, recipe_id, recipe_url, note_text } = entry;
  const recipeKey = buildRecipeNoteKey(recipe_id, recipe_url);
  const normalizedUrl = normalizeRecipeNoteUrl(recipe_url);
  const recipeIdNum = Number(recipe_id);
  const cleanedNote = String(note_text || '').trim();

  if (!recipeKey) return callback(new Error('Receptidentiteit ontbreekt.'));
  if (!cleanedNote) return callback(new Error('Notitietekst ontbreekt.'));

  const query = `
    INSERT INTO recipe_notes (user_id, database_id, recipe_id, recipe_url, recipe_key, note_text, updated_at)
    VALUES ($1, $2, $3, $4, $5, $6, NOW())
    ON CONFLICT (user_id, database_id, recipe_key)
    DO UPDATE SET
      recipe_id = EXCLUDED.recipe_id,
      recipe_url = EXCLUDED.recipe_url,
      note_text = EXCLUDED.note_text,
      updated_at = NOW()
    RETURNING id, recipe_id, recipe_url, recipe_key, note_text
  `;

  pool.query(
    query,
    [
      user_id,
      database_id,
      Number.isInteger(recipeIdNum) && recipeIdNum > 0 ? recipeIdNum : null,
      normalizedUrl || null,
      recipeKey,
      cleanedNote
    ],
    (err, result) => {
      if (err) {
        console.error('Fout bij opslaan receptnotitie:', err);
        return callback(err);
      }
      callback(null, result.rows[0] || null);
    }
  );
}

function deleteRecipeNote(entry, callback) {
  const { user_id, database_id, recipe_id, recipe_url } = entry;
  const recipeKey = buildRecipeNoteKey(recipe_id, recipe_url);
  if (!recipeKey) return callback(new Error('Receptidentiteit ontbreekt.'));

  const query = `
    DELETE FROM recipe_notes
    WHERE user_id = $1
      AND database_id = $2
      AND recipe_key = $3
    RETURNING id
  `;
  pool.query(query, [user_id, database_id, recipeKey], (err, result) => {
    if (err) {
      console.error('Fout bij verwijderen receptnotitie:', err);
      return callback(err);
    }
    callback(null, { deleted: !!result.rows[0] });
  });
}

// Sleutel om dubbele boodschappen te herkennen: hoofdletters, accenten en
// dubbele spaties tellen niet mee, de hoeveelheid ("500 g bloem") wel — anders
// zou een tweede recept met een andere hoeveelheid stilletjes verdwijnen.
function buildShoppingItemKey(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function createIntegrationToken(entry, callback) {
  const { token_hash, user_id, database_id, label } = entry;
  pool.query(
    `INSERT INTO integration_tokens (token_hash, user_id, database_id, label)
     VALUES ($1, $2, $3, $4) RETURNING id, created_at`,
    [token_hash, user_id, database_id, label || null],
    (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows[0]);
    }
  );
}

function findIntegrationToken(tokenHash, callback) {
  pool.query(
    `UPDATE integration_tokens SET last_used_at = NOW()
     WHERE token_hash = $1
     RETURNING id, user_id, database_id`,
    [tokenHash],
    (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows[0] || null);
    }
  );
}

function listIntegrationTokens(userId, callback) {
  pool.query(
    `SELECT t.id, t.label, t.created_at, t.last_used_at, rd.name AS database_name
     FROM integration_tokens t JOIN recipe_databases rd ON rd.id = t.database_id
     WHERE t.user_id = $1 ORDER BY t.created_at DESC`,
    [userId],
    (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows || []);
    }
  );
}

function revokeIntegrationToken(entry, callback) {
  pool.query(
    'DELETE FROM integration_tokens WHERE id = $1 AND user_id = $2 RETURNING id',
    [entry.id, entry.user_id],
    (err, result) => {
      if (err) return callback(err);
      callback(null, (result.rows || []).length > 0);
    }
  );
}

function listShoppingListItems(entry, callback) {
  const { database_id } = entry;
  const query = `
    SELECT id, name, name_key, source_title, is_checked, created_at
    FROM shopping_list_items
    WHERE database_id = $1
    ORDER BY is_checked ASC, created_at ASC, id ASC
  `;
  pool.query(query, [database_id], (err, result) => {
    if (err) {
      console.error('Fout bij ophalen boodschappenlijst:', err);
      return callback(err);
    }
    callback(null, result.rows || []);
  });
}

// Voegt meerdere producten in één keer toe. Een product dat al op de lijst
// staat wordt niet gedupliceerd maar weer op 'nog te kopen' gezet.
function addShoppingListItems(entry, callback) {
  const { database_id, added_by_user_id, items } = entry;
  const cleaned = [];
  const seenKeys = new Set();

  (Array.isArray(items) ? items : []).forEach(item => {
    const name = String(item?.name || '').trim().replace(/\s+/g, ' ').slice(0, 200);
    const key = buildShoppingItemKey(name);
    if (!name || !key || seenKeys.has(key)) return;
    seenKeys.add(key);
    cleaned.push({
      name,
      key,
      source: String(item?.source_title || '').trim().slice(0, 200) || null
    });
  });

  if (!cleaned.length) return callback(new Error('Geen producten om toe te voegen.'));

  const values = [];
  const params = [];
  cleaned.forEach((item, index) => {
    const base = index * 5;
    values.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5})`);
    params.push(database_id, item.name, item.key, item.source, added_by_user_id || null);
  });

  const query = `
    INSERT INTO shopping_list_items (database_id, name, name_key, source_title, added_by_user_id)
    VALUES ${values.join(', ')}
    ON CONFLICT (database_id, name_key)
    DO UPDATE SET
      name = EXCLUDED.name,
      source_title = COALESCE(EXCLUDED.source_title, shopping_list_items.source_title),
      is_checked = FALSE,
      updated_at = NOW()
    RETURNING id
  `;

  pool.query(query, params, (err, result) => {
    if (err) {
      console.error('Fout bij toevoegen aan boodschappenlijst:', err);
      return callback(err);
    }
    callback(null, { added: (result.rows || []).length });
  });
}

function updateShoppingListItem(entry, callback) {
  const { database_id, item_id, is_checked, name } = entry;
  const hasName = typeof name === 'string' && name.trim();
  const cleanedName = hasName ? name.trim().replace(/\s+/g, ' ').slice(0, 200) : null;

  const query = `
    UPDATE shopping_list_items
    SET
      is_checked = COALESCE($3, is_checked),
      name = COALESCE($4, name),
      name_key = COALESCE($5, name_key),
      updated_at = NOW()
    WHERE id = $1
      AND database_id = $2
    RETURNING id, name, name_key, source_title, is_checked, created_at
  `;
  const params = [
    item_id,
    database_id,
    typeof is_checked === 'boolean' ? is_checked : null,
    cleanedName,
    cleanedName ? buildShoppingItemKey(cleanedName) : null
  ];

  pool.query(query, params, (err, result) => {
    if (err) {
      console.error('Fout bij bijwerken boodschap:', err);
      return callback(err);
    }
    callback(null, result.rows[0] || null);
  });
}

function deleteShoppingListItem(entry, callback) {
  const { database_id, item_id } = entry;
  const query = `
    DELETE FROM shopping_list_items
    WHERE id = $1
      AND database_id = $2
    RETURNING id
  `;
  pool.query(query, [item_id, database_id], (err, result) => {
    if (err) {
      console.error('Fout bij verwijderen boodschap:', err);
      return callback(err);
    }
    callback(null, { deleted: !!result.rows[0] });
  });
}

function clearShoppingListItems(entry, callback) {
  const { database_id, only_checked } = entry;
  const query = only_checked
    ? 'DELETE FROM shopping_list_items WHERE database_id = $1 AND is_checked = TRUE RETURNING id'
    : 'DELETE FROM shopping_list_items WHERE database_id = $1 RETURNING id';
  pool.query(query, [database_id], (err, result) => {
    if (err) {
      console.error('Fout bij legen boodschappenlijst:', err);
      return callback(err);
    }
    callback(null, { deleted: (result.rows || []).length });
  });
}

// Gebruiker toevoegen
function addUser(email, passwordHash, callback) {
  const query = 'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id';
  pool.query(query, [email, passwordHash], (err, result) => {
    if (err) {
      console.error('❌ Fout bij toevoegen gebruiker:', err);
      if (err.code === 'ECONNREFUSED') {
        return callback(new Error('Database connection failed. Check your DATABASE_URL.'));
      }
      return callback(err);
    }
    createPersonalDatabase(result.rows[0].id, callback);
  });
}

// Google-account: geen wachtwoord, en het e-mailadres is al door Google
// geverifieerd. Verder krijgt zo'n account precies dezelfde opzet.
function addGoogleUser(email, googleSub, callback) {
  const query = `
    INSERT INTO users (email, password_hash, google_sub, is_verified)
    VALUES ($1, NULL, $2, TRUE)
    RETURNING id
  `;
  pool.query(query, [email, googleSub], (err, result) => {
    if (err) {
      console.error('❌ Fout bij toevoegen Google-gebruiker:', err);
      return callback(err);
    }
    createPersonalDatabase(result.rows[0].id, callback);
  });
}

// Bestaand account koppelen aan Google (zelfde e-mailadres).
// Was het account nog niet bevestigd, dan weten we niet wie het wachtwoord
// heeft gekozen: iemand kan andermans adres hebben geregistreerd in de hoop
// dat de echte eigenaar later met Google inlogt. Dat wachtwoord gooien we
// dan weg; de eigenaar kan via 'Wachtwoord vergeten' een eigen instellen.
function linkGoogleAccount(userId, googleSub, callback) {
  pool.query(
    `UPDATE users
        SET google_sub = $2,
            password_hash = CASE WHEN is_verified THEN password_hash ELSE NULL END,
            verification_token = NULL,
            token_expires = NULL,
            is_verified = TRUE
      WHERE id = $1`,
    [userId, googleSub],
    err => callback(err || null)
  );
}

// Persoonlijke database + lidmaatschap aanmaken voor een nieuwe gebruiker.
function createPersonalDatabase(userId, callback) {
  pool.query(`
      INSERT INTO recipe_databases (owner_user_id, name, is_personal)
      VALUES ($1, 'Mijn persoonlijke kookboek', TRUE)
      ON CONFLICT DO NOTHING
      RETURNING id
    `, [userId], (dbErr, dbRes) => {
      if (dbErr) return callback(dbErr);
      const dbId = dbRes.rows[0]?.id;
      if (!dbId) {
        pool.query(`
          SELECT id
          FROM recipe_databases
          WHERE owner_user_id = $1
            AND is_personal = TRUE
          LIMIT 1
        `, [userId], (lookupErr, lookupRes) => {
          if (lookupErr) return callback(lookupErr);
          const personalDbId = lookupRes.rows[0]?.id;
          if (!personalDbId) return callback(new Error('Persoonlijke database kon niet worden aangemaakt.'));
          pool.query(`
            INSERT INTO database_members (database_id, user_id, role)
            VALUES ($1, $2, 'admin')
            ON CONFLICT (database_id, user_id) DO NOTHING
          `, [personalDbId, userId], memberErr => {
            if (memberErr) return callback(memberErr);
            console.log('✅ User added with ID:', userId);
            callback(null, { id: userId });
          });
        });
        return;
      }
      pool.query(`
        INSERT INTO database_members (database_id, user_id, role)
        VALUES ($1, $2, 'admin')
        ON CONFLICT (database_id, user_id) DO NOTHING
      `, [dbId, userId], memberErr => {
        if (memberErr) return callback(memberErr);
        console.log('✅ User added with ID:', userId);
        callback(null, { id: userId });
      });
  });
}

// Gebruiker ophalen op basis van email. Hoofdletters tellen niet mee: oudere
// accounts zijn soms met hoofdletters opgeslagen. Staat hetzelfde adres er
// toch in twee varianten in, dan wint de exacte match en daarna de oudste.
function getUserByEmail(email, callback) {
  const query = `
    SELECT * FROM users
     WHERE LOWER(email) = LOWER($1)
     ORDER BY (email = $1) DESC, id ASC
     LIMIT 1
  `;
  pool.query(query, [email], (err, result) => {
    if (err) {
      console.error('❌ Fout bij ophalen gebruiker:', err);
      if (err.code === 'ECONNREFUSED') {
        return callback(new Error('Database connection failed. Check your DATABASE_URL.'));
      }
      return callback(err);
    }
    callback(null, result.rows[0]);
  });
}

function getUserRecipePackOnboardingSeen(userId, callback) {
  const query = `
    SELECT recipe_pack_onboarding_seen
    FROM users
    WHERE id = $1
    LIMIT 1
  `;
  pool.query(query, [userId], (err, result) => {
    if (err) return callback(err);
    const seen = !!(result.rows[0] && result.rows[0].recipe_pack_onboarding_seen);
    callback(null, seen);
  });
}

function setUserRecipePackOnboardingSeen(userId, seen, callback) {
  const query = `
    UPDATE users
    SET recipe_pack_onboarding_seen = $1
    WHERE id = $2
  `;
  pool.query(query, [!!seen, userId], (err) => {
    if (err) return callback(err);
    callback(null, { success: true });
  });
}

function getRecipeCountForDatabase(databaseId, callback) {
  const query = `
    SELECT COUNT(*)::int AS count
    FROM recipes
    WHERE database_id = $1
  `;
  pool.query(query, [databaseId], (err, result) => {
    if (err) return callback(err);
    callback(null, Number(result.rows[0]?.count || 0));
  });
}

function getRecipeUrlsForDatabase(databaseId, callback) {
  pool.query(
    `SELECT url FROM recipes WHERE database_id = $1 AND url IS NOT NULL`,
    [databaseId],
    (err, result) => {
      if (err) return callback(err);
      callback(null, result.rows.map(row => row.url));
    }
  );
}

function addRecipePackToDatabase(databaseId, userId, recipes, callback) {
  const normalizedRecipes = Array.isArray(recipes) ? recipes : [];
  const run = async () => {
    let inserted = 0;
    let skipped = 0;

    for (const recipe of normalizedRecipes) {
      const title = String(recipe?.title || '').trim();
      const url = String(recipe?.url || '').trim();
      if (!title || !url) {
        skipped += 1;
        continue;
      }

      const existing = await pool.query(
        `SELECT id FROM recipes WHERE database_id = $1 AND LOWER(url) = LOWER($2) LIMIT 1`,
        [databaseId, url]
      );
      if (existing.rows[0]) {
        skipped += 1;
        continue;
      }

      await pool.query(
        `INSERT INTO recipes (title, url, dish_type, meal_type, time_required, meal_category, calories, user_id, database_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          title,
          url,
          recipe.dish_type || null,
          recipe.meal_type || null,
          recipe.time_required || null,
          recipe.meal_category || null,
          recipe.calories ?? null,
          userId,
          databaseId
        ]
      );
      inserted += 1;
    }

    return { inserted, skipped, total: normalizedRecipes.length };
  };

  run().then(
    result => callback(null, result),
    err => callback(err)
  );
}

async function closeDatabasePool() {
  await pool.end();
}

// ----- Demo/voorbeeld-dataset voor niet-ingelogde bezoekers -----
// Eén vaste, herkenbare gebruiker met een eigen persoonlijke database gevuld met
// een aantal voorbeeldrecepten. Deze gebruiker kan nooit inloggen (onbruikbare
// wachtwoord-hash) en dient enkel als bron voor de read-only demo-weergave.
async function ensureDemoUser(email) {
  const insert = await pool.query(
    `INSERT INTO users (email, password_hash, is_verified)
     VALUES ($1, $2, TRUE)
     ON CONFLICT (email) DO NOTHING
     RETURNING id`,
    [email, 'demo-account-no-login']
  );
  if (insert.rows[0]?.id) return insert.rows[0].id;
  const existing = await pool.query(
    'SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1',
    [email]
  );
  return existing.rows[0]?.id || null;
}

async function ensureDemoDatabase(userId) {
  const existing = await pool.query(
    `SELECT id FROM recipe_databases WHERE owner_user_id = $1 AND is_personal = TRUE LIMIT 1`,
    [userId]
  );
  if (existing.rows[0]?.id) return existing.rows[0].id;
  const created = await pool.query(
    `INSERT INTO recipe_databases (owner_user_id, name, is_personal)
     VALUES ($1, 'Voorbeeldrecepten', TRUE)
     RETURNING id`,
    [userId]
  );
  const dbId = created.rows[0].id;
  await pool.query(
    `INSERT INTO database_members (database_id, user_id, role)
     VALUES ($1, $2, 'admin')
     ON CONFLICT (database_id, user_id) DO NOTHING`,
    [dbId, userId]
  );
  return dbId;
}

async function ensureDemoRecipes(databaseId, userId, recipes) {
  const list = Array.isArray(recipes) ? recipes : [];
  for (const recipe of list) {
    const title = String(recipe?.title || '').trim();
    const url = String(recipe?.url || '').trim();
    if (!title || !url) continue;

    const existing = await pool.query(
      `SELECT id FROM recipes WHERE database_id = $1 AND LOWER(url) = LOWER($2) LIMIT 1`,
      [databaseId, url]
    );
    if (existing.rows[0]) continue;

    await pool.query(
      `INSERT INTO recipes (title, url, dish_type, meal_type, time_required, meal_category, calories, user_id, database_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        title,
        url,
        recipe.dish_type || null,
        recipe.meal_type || null,
        recipe.time_required || null,
        recipe.meal_category || null,
        recipe.calories ?? null,
        userId,
        databaseId
      ]
    );
  }
}

// Idempotente seed: zorgt dat de demo-gebruiker, -database en -recepten bestaan.
async function seedDemoData(email, recipes) {
  const userId = await ensureDemoUser(email);
  if (!userId) return null;
  const databaseId = await ensureDemoDatabase(userId);
  await ensureDemoRecipes(databaseId, userId, recipes);
  return { userId, databaseId };
}

// Gerichte, reproduceerbare vervang-migratie voor de demo-dataset: verwijdert
// specifieke recepten op URL en voegt hun vervangers toe. Idempotent — opnieuw
// draaien doet niets meer zodra de vervanging al is doorgevoerd (de oude URL
// bestaat dan niet meer, en de nieuwe wordt niet dubbel ingevoegd).
async function replaceDemoRecipes(databaseId, userId, replacements) {
  const list = Array.isArray(replacements) ? replacements : [];
  for (const { removeUrl, add } of list) {
    if (removeUrl) {
      await pool.query(
        `DELETE FROM recipes WHERE database_id = $1 AND LOWER(url) = LOWER($2)`,
        [databaseId, String(removeUrl).trim()]
      );
    }
    if (add) {
      await ensureDemoRecipes(databaseId, userId, [add]);
    }
  }
}

// Runtime-lookup van het database-id van de demo-gebruiker (voor guest-requests).
async function getDemoDatabaseId(email) {
  const res = await pool.query(
    `SELECT rd.id
     FROM recipe_databases rd
     JOIN users u ON u.id = rd.owner_user_id
     WHERE LOWER(u.email) = LOWER($1) AND rd.is_personal = TRUE
     LIMIT 1`,
    [email]
  );
  return res.rows[0]?.id || null;
}

// ----- Email verification helpers -----
// Verificatie- en resettokens slaan we alleen gehasht op (zie hashToken in
// server.js): wie de database inziet, kan er dan geen accounts mee openen.
// Opzoeken gebeurt ook op de ongehashte waarde, voor links die nog van vóór
// het hashen zijn verstuurd; die verlopen vanzelf binnen een dag.
async function setVerificationToken(userId, tokenHash, expires) {
  const q = `
    UPDATE users
       SET verification_token = $1,
           token_expires      = $2
     WHERE id = $3
       AND is_verified = FALSE
     RETURNING id
  `;
  const res = await pool.query(q, [tokenHash, expires, userId]);
  return res.rows[0];
}

async function getUserByVerificationToken(tokenHash, rawToken) {
  const q = `
    SELECT id, email, token_expires, is_verified
      FROM users
     WHERE verification_token IN ($1, $2)
     LIMIT 1
  `;
  const res = await pool.query(q, [tokenHash, rawToken]);
  return res.rows[0];
}

// Opnieuw registreren op een adres dat nog niet bevestigd is: het nieuwe
// wachtwoord vervangt het oude. Zo kan iemand die andermans adres heeft
// geregistreerd het account niet houden als de echte eigenaar zich aanmeldt
// en de bevestigingslink aanklikt.
async function replaceUnverifiedPassword(userId, passwordHash) {
  const res = await pool.query(
    `UPDATE users SET password_hash = $2 WHERE id = $1 AND is_verified = FALSE RETURNING id`,
    [userId, passwordHash]
  );
  return res.rows[0];
}

async function verifyUserById(userId) {
  const q = `
    UPDATE users
       SET is_verified = TRUE,
           verification_token = NULL,
           token_expires = NULL
     WHERE id = $1
     RETURNING id
  `;
  const res = await pool.query(q, [userId]);
  return res.rows[0];
}

async function setPasswordResetToken(userId, tokenHash, expires) {
  const q = `
    UPDATE users
       SET reset_token = $1,
           reset_token_expires = $2
     WHERE id = $3
     RETURNING id
  `;
  const res = await pool.query(q, [tokenHash, expires, userId]);
  return res.rows[0];
}

async function getUserByPasswordResetToken(tokenHash, rawToken) {
  const q = `
    SELECT id, email, reset_token_expires
      FROM users
     WHERE reset_token IN ($1, $2)
     LIMIT 1
  `;
  const res = await pool.query(q, [tokenHash, rawToken]);
  return res.rows[0];
}

async function updateUserPasswordById(userId, passwordHash) {
  const q = `
    UPDATE users
       SET password_hash = $1,
           reset_token = NULL,
           reset_token_expires = NULL,
           password_changed_at = NOW()
     WHERE id = $2
     RETURNING id
  `;
  const res = await pool.query(q, [passwordHash, userId]);
  return res.rows[0];
}

// Voor de login-controle: bestaat het account nog, en sinds wanneer geldt
// het huidige wachtwoord? Tokens van daarvoor tellen niet meer.
async function getUserSessionInfo(userId) {
  const res = await pool.query(
    'SELECT id, password_changed_at FROM users WHERE id = $1 LIMIT 1',
    [userId]
  );
  return res.rows[0] || null;
}

function listAccessibleDatabases(userId, callback) {
  const query = `
    SELECT
      rd.id AS owner_user_id,
      rd.id AS database_id,
      owner.email AS owner_email,
      rd.name AS database_name,
      rd.is_personal AS is_personal,
      (dm.role = 'admin') AS is_owner,
      (dm.role = 'admin') AS can_manage
    FROM database_members dm
    JOIN recipe_databases rd ON rd.id = dm.database_id
    JOIN users owner ON owner.id = rd.owner_user_id
    WHERE dm.user_id = $1
    ORDER BY rd.is_personal DESC, LOWER(rd.name) ASC
  `;
  pool.query(query, [userId], (err, result) => {
    if (err) return callback(err);
    callback(null, result.rows || []);
  });
}

function userHasDatabaseAccess(userId, databaseId, callback) {
  const query = `
    SELECT 1
    FROM database_members
    WHERE database_id = $1
      AND user_id = $2
    LIMIT 1
  `;
  pool.query(query, [databaseId, userId], (err, result) => {
    if (err) return callback(err);
    callback(null, !!result.rows[0]);
  });
}

function userCanManageDatabase(userId, databaseId, callback) {
  const query = `
    SELECT 1
    FROM database_members
    WHERE database_id = $1
      AND user_id = $2
      AND role = 'admin'
    LIMIT 1
  `;
  pool.query(query, [databaseId, userId], (err, result) => {
    if (err) return callback(err);
    callback(null, !!result.rows[0]);
  });
}

async function getPersonalDatabaseId(userId) {
  const query = `
    SELECT id
    FROM recipe_databases
    WHERE owner_user_id = $1
      AND is_personal = TRUE
    LIMIT 1
  `;
  const result = await pool.query(query, [userId]);
  return result.rows[0]?.id || null;
}

async function getOrCreateDefaultSharedDatabase(ownerUserId) {
  const existing = await pool.query(`
    SELECT id, legacy_seed_cleaned
    FROM recipe_databases
    WHERE owner_user_id = $1
      AND is_default_shared = TRUE
    LIMIT 1
  `, [ownerUserId]);
  if (existing.rows[0]?.id) return existing.rows[0].id;

  const created = await pool.query(`
    INSERT INTO recipe_databases (owner_user_id, name, is_personal, is_default_shared, legacy_seed_cleaned)
    VALUES ($1, 'Gezamenlijk kookboek', FALSE, TRUE, TRUE)
    RETURNING id
  `, [ownerUserId]);
  const dbId = created.rows[0].id;

  await pool.query(`
    INSERT INTO database_members (database_id, user_id, role)
    VALUES ($1, $2, 'admin')
    ON CONFLICT (database_id, user_id) DO NOTHING
  `, [dbId, ownerUserId]);

  return dbId;
}

function inviteUserToDatabase(databaseId, inviterUserId, inviteEmail, callback) {
  const normalizedEmail = String(inviteEmail || '').trim().toLowerCase();
  if (!normalizedEmail) return callback(new Error('E-mailadres ontbreekt.'));

  (async () => {
    const canManage = await new Promise((resolve, reject) => {
      userCanManageDatabase(inviterUserId, databaseId, (err, ok) => err ? reject(err) : resolve(ok));
    });
    if (!canManage) throw new Error('Je mag deze database niet delen.');

    const dbRes = await pool.query(`
      SELECT owner_user_id, is_personal
      FROM recipe_databases
      WHERE id = $1
      LIMIT 1
    `, [databaseId]);
    const dbRow = dbRes.rows[0];
    if (!dbRow) throw new Error('Kookboek niet gevonden.');

    let targetDatabaseId = Number(databaseId);
    if (dbRow.is_personal) {
      targetDatabaseId = await getOrCreateDefaultSharedDatabase(dbRow.owner_user_id);
    }

    const userRes = await pool.query(
      'SELECT id, email FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1',
      [normalizedEmail]
    );
    const invitedUser = userRes.rows[0] || null;

    if (invitedUser && Number(invitedUser.id) === Number(inviterUserId)) {
      throw new Error('Je kunt jezelf niet uitnodigen.');
    }

    if (invitedUser) {
      const insertRes = await pool.query(`
        INSERT INTO database_members (database_id, user_id, role)
        VALUES ($1, $2, 'member')
        ON CONFLICT (database_id, user_id) DO NOTHING
        RETURNING id
      `, [targetDatabaseId, invitedUser.id]);
      callback(null, {
        type: 'member',
        email: invitedUser.email,
        member_user_id: invitedUser.id,
        database_id: targetDatabaseId,
        already_had_access: !insertRes.rows[0]
      });
      return;
    }

    const inviteRes = await pool.query(`
      INSERT INTO database_invites (database_id, invited_email, invited_by_user_id, status)
      VALUES ($1, $2, $3, 'pending')
      RETURNING id, database_id, invited_email, status, created_at
    `, [targetDatabaseId, normalizedEmail, inviterUserId]);
    callback(null, {
      type: 'invite',
      ...inviteRes.rows[0]
    });
  })().catch(callback);
}

function listDatabaseMembers(databaseId, callback) {
  const query = `
    SELECT
      dm.user_id AS member_user_id,
      u.email,
      dm.role,
      dm.created_at
    FROM database_members dm
    JOIN users u ON u.id = dm.user_id
    WHERE dm.database_id = $1
    ORDER BY LOWER(u.email) ASC
  `;
  pool.query(query, [databaseId], (err, result) => {
    if (err) return callback(err);
    callback(null, result.rows || []);
  });
}

function listDatabaseInvites(databaseId, callback) {
  const query = `
    SELECT id, invited_email AS invite_email, status, created_at
    FROM database_invites
    WHERE database_id = $1
      AND status = 'pending'
    ORDER BY created_at DESC
  `;
  pool.query(query, [databaseId], (err, result) => {
    if (err) return callback(err);
    callback(null, result.rows || []);
  });
}

function revokeDatabaseMember(databaseId, memberUserId, callback) {
  const query = `
    DELETE FROM database_members
    WHERE database_id = $1
      AND user_id = $2
      AND role <> 'admin'
  `;
  pool.query(query, [databaseId, memberUserId], (err) => {
    if (err) return callback(err);
    callback(null);
  });
}

function revokeDatabaseInvite(databaseId, inviteId, callback) {
  const query = `
    UPDATE database_invites
    SET status = 'revoked'
    WHERE id = $1
      AND database_id = $2
      AND status = 'pending'
    RETURNING id
  `;
  pool.query(query, [inviteId, databaseId], (err, result) => {
    if (err) return callback(err);
    callback(null, !!result.rows[0]);
  });
}

function acceptPendingInvitesForUser(userId, email, callback) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!normalizedEmail) return callback(null, { accepted: 0 });

  const insertAccessQuery = `
    INSERT INTO database_members (database_id, user_id, role)
    SELECT DISTINCT di.database_id, $1, 'member'
    FROM database_invites di
    WHERE LOWER(di.invited_email) = LOWER($2)
      AND di.status = 'pending'
    ON CONFLICT (database_id, user_id) DO NOTHING
  `;

  const acceptInviteQuery = `
    UPDATE database_invites
    SET status = 'accepted',
        accepted_by_user_id = $1,
        accepted_at = NOW()
    WHERE LOWER(invited_email) = LOWER($2)
      AND status = 'pending'
  `;

  pool.query(insertAccessQuery, [userId, normalizedEmail], (insertErr) => {
    if (insertErr) return callback(insertErr);
    pool.query(acceptInviteQuery, [userId, normalizedEmail], (acceptErr, acceptRes) => {
      if (acceptErr) return callback(acceptErr);
      callback(null, { accepted: acceptRes.rowCount || 0 });
    });
  });
}


async function loadCrawlerIndexFromDatabase() {
  try {
    const result = await pool.query(
      `SELECT data FROM crawler_index WHERE key = 'internet-recipes' LIMIT 1`
    );
    if (!result.rows.length) return null;
    return result.rows[0].data;
  } catch (_err) {
    return null;
  }
}

async function saveCrawlerIndexToDatabase(index) {
  await pool.query(
    `INSERT INTO crawler_index (key, data, updated_at)
     VALUES ('internet-recipes', $1, NOW())
     ON CONFLICT (key) DO UPDATE SET data = $1, updated_at = NOW()`,
    [JSON.stringify(index)]
  );
}

module.exports = {
  getRecipes,
  getRandomRecipe,
  addRecipe,
  upsertExternalRecipeToDatabase,
  findRecipeIdByLink,
  listLinkRecipesForDatabase,
  convertLinkRecipeToOwn,
  updateRecipe,
  deleteRecipe,
  getRecipeByIdForOwner,
  getRecipeById,
  addOwnRecipe,
  updateOwnRecipe,
  setRecipePhoto,
  getRecipePhoto,
  deleteRecipePhoto,
  importRecipeToUserDatabase,
  addUser,
  addGoogleUser,
  linkGoogleAccount,
  getUserByEmail,
  getUserRecipePackOnboardingSeen,
  setUserRecipePackOnboardingSeen,
  getRecipeCountForDatabase,
  addRecipePackToDatabase,
  getRecipeUrlsForDatabase,
  seedDemoData,
  getDemoDatabaseId,
  replaceDemoRecipes,
  setVerificationToken,          
  getUserByVerificationToken,    
  verifyUserById,
  setPasswordResetToken,
  getUserByPasswordResetToken,
  updateUserPasswordById,
  getUserSessionInfo,
  replaceUnverifiedPassword,
  getMealPlanForWeek,
  upsertMealPlanEntry,
  deleteMealPlanEntry,
  listRecipeNotesForDatabase,
  upsertRecipeNote,
  deleteRecipeNote,
  listShoppingListItems,
  createIntegrationToken,
  findIntegrationToken,
  listIntegrationTokens,
  revokeIntegrationToken,
  addShoppingListItems,
  updateShoppingListItem,
  deleteShoppingListItem,
  clearShoppingListItems,
  listAccessibleDatabases,
  userHasDatabaseAccess,
  userCanManageDatabase,
  getPersonalDatabaseId,
  inviteUserToDatabase,
  listDatabaseMembers,
  listDatabaseInvites,
  revokeDatabaseMember,
  revokeDatabaseInvite,
  acceptPendingInvitesForUser,
  closeDatabasePool,
  loadCrawlerIndexFromDatabase,
  saveCrawlerIndexToDatabase
};
