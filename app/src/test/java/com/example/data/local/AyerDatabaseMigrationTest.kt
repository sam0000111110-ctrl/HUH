package com.example.data.local

import android.app.Application
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import androidx.sqlite.db.SupportSQLiteOpenHelper
import androidx.sqlite.db.framework.FrameworkSQLiteOpenHelperFactory
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.io.File

/**
 * Runs every shipped database migration against real SQLite and compares the result with the
 * schema JSON Room exports for that version, so a migration that produces a different shape than
 * the exported schema fails here instead of on a user's phone.
 *
 * Adding a migration is a two-part change: declare it in [AyerDatabase], and add it to [MIGRATIONS]
 * below. Once the two endpoint schema files are committed the loop picks it up with no other edit.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34])
class AyerDatabaseMigrationTest {

    private companion object {
        const val SCHEMA_DIR = "com.example.data.local.AyerDatabase"

        /** Room writes the table name into the exported `createSql` as a placeholder. */
        const val TABLE_NAME = "\${TABLE_NAME}"

        /** Every migration the database ships, oldest first. */
        val MIGRATIONS: List<Migration> = listOf(
            AyerDatabase.MIGRATION_8_9,
            AyerDatabase.MIGRATION_9_10,
            AyerDatabase.MIGRATION_10_11,
            AyerDatabase.MIGRATION_11_12,
            AyerDatabase.MIGRATION_12_13
        )

        val PENDING_WRITES_COLUMNS = listOf(
            "id",
            "idempotencyKey",
            "kind",
            "payload",
            "createdAtMs",
            "attempts",
            "nextAttemptAtMs"
        )

        /** Tables SQLite and Room create for their own bookkeeping; never part of a schema. */
        val INTERNAL_TABLES = setOf("android_metadata", "room_master_table", "sqlite_sequence")
    }

    @Test
    fun migratesFrom11To12AndCreatesThePendingWritesQueue() {
        withMigratedDatabase(AyerDatabase.MIGRATION_11_12) { db ->
            assertTrue(
                "pending_writes is missing after migrating 11 -> 12; the offline write queue " +
                    "would crash on first use",
                "pending_writes" in tableNames(db)
            )
            assertEquals(
                "pending_writes columns do not match PendingWriteEntity",
                PENDING_WRITES_COLUMNS,
                columns(db, "pending_writes").keys.toList()
            )
            assertTrue(
                "the idempotency key has no unique index, so a retried write could be queued twice",
                uniqueIndexes(db, "pending_writes").any { it == listOf("idempotencyKey") }
            )
        }
    }

    /**
     * Every migration whose two endpoint schemas are committed is run and checked against the
     * exported schema of its target version.
     */
    @Test
    fun everyMigrationWhoseSchemasAreCommittedMatchesTheExportedSchema() {
        val onDisk = schemaVersionsOnDisk()
        val validated = mutableListOf<String>()

        for (migration in MIGRATIONS) {
            val from = migration.startVersion
            val to = migration.endVersion
            if (from !in onDisk || to !in onDisk) continue

            withMigratedDatabase(migration) { db ->
                assertMatchesSchema(db, readSchema(to), "$from -> $to")
            }
            validated += "$from->$to"
        }

        assertTrue(
            "no migration was validated: schemas on disk are $onDisk, migrations are " +
                MIGRATIONS.map { "${it.startVersion}->${it.endVersion}" },
            validated.isNotEmpty()
        )
        assertTrue(
            "the 11 -> 12 migration is not being validated; the committed schemas are $onDisk",
            "11->12" in validated
        )
    }

    /**
     * The newest exported schema must be the version the migration chain ends at. Bumping the
     * database version without adding the migration to [MIGRATIONS] fails here.
     */
    @Test
    fun theCurrentDatabaseVersionHasACommittedSchema() {
        val onDisk = schemaVersionsOnDisk()
        val chainEnd = MIGRATIONS.maxOf { it.endVersion }

        assertTrue(
            "no Room schemas were found under ${schemaRoot()}; the migration test cannot verify " +
                "anything without them",
            onDisk.isNotEmpty()
        )
        assertEquals(
            "the newest committed schema is ${onDisk.maxOrNull()} but the migrations in " +
                "AyerDatabaseMigrationTest end at $chainEnd; bump @Database version and add the " +
                "new migration to MIGRATIONS so it gets the same test",
            onDisk.maxOrNull(),
            chainEnd
        )
    }

    /**
     * The comparison is only meaningful if the JSON came from the committed schema directory: a
     * copy under `build/` is regenerated from the current entities, so it would declare columns no
     * migration creates and fail a migration that is correct.
     */
    @Test
    fun theSchemasComeFromTheCommittedDirectory() {
        val root = schemaRoot()
        val versions = schemaVersionsOnDisk()
        println("Room schemas read from $root: versions $versions")

        assertTrue(
            "the migration test read its schemas from $root, which is not the committed " +
                "app/schemas/$SCHEMA_DIR",
            root.invariantSeparatorsPath.endsWith("/app/schemas/$SCHEMA_DIR"),
        )
        assertTrue(
            "no Room schema JSON was found under $root; versions found: $versions",
            versions.isNotEmpty(),
        )
    }

    /** Builds the `from` database from its exported schema, migrates it, and hands over the result. */
    private fun withMigratedDatabase(
        migration: Migration,
        check: (SupportSQLiteDatabase) -> Unit
    ) {
        val from = migration.startVersion
        val app = ApplicationProvider.getApplicationContext<Application>()
        val sourceSchema = readSchema(from)
        val helper = FrameworkSQLiteOpenHelperFactory().create(
            SupportSQLiteOpenHelper.Configuration.builder(app)
                .name(null)
                .callback(object : SupportSQLiteOpenHelper.Callback(from) {
                    override fun onCreate(db: SupportSQLiteDatabase) {
                        for (entity in sourceSchema.getJSONArray("entities").objects()) {
                            val table = entity.getString("tableName")
                            db.execSQL(entity.getString("createSql").replace(TABLE_NAME, table))
                            for (index in entity.optJSONArray("indices").objects()) {
                                db.execSQL(index.getString("createSql").replace(TABLE_NAME, table))
                            }
                        }
                    }

                    override fun onUpgrade(db: SupportSQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit
                })
                .build()
        )
        try {
            val db = helper.writableDatabase
            migration.migrate(db)
            check(db)
        } finally {
            helper.close()
        }
    }

    /** Compares the migrated database with the exported schema of its target version. */
    private fun assertMatchesSchema(db: SupportSQLiteDatabase, schema: JSONObject, context: String) {
        val expectedTables = mutableSetOf<String>()

        for (entity in schema.getJSONArray("entities").objects()) {
            val table = entity.getString("tableName")
            expectedTables += table
            val actual = columns(db, table)
            assertTrue("$context: table $table is missing after the migration", actual.isNotEmpty())

            val declared = entity.getJSONArray("fields").objects()
                .map { it.getString("columnName") }
                .toSet()
            for (field in entity.getJSONArray("fields").objects()) {
                val column = field.getString("columnName")
                val found = actual[column]
                    ?: throw AssertionError(
                        "$context: column $table.$column is missing after the migration; " +
                            "declared but absent: ${declared - actual.keys}; " +
                            "present but undeclared: ${actual.keys - declared}. " +
                            "A schema file rewritten by the build against an unchanged " +
                            "@Database version reads exactly like this",
                    )
                assertEquals(
                    "$context: column $table.$column has the wrong type",
                    field.getString("affinity").uppercase(),
                    found.type.uppercase()
                )
                assertEquals(
                    "$context: column $table.$column has the wrong nullability",
                    field.optBoolean("notNull", false),
                    found.notNull
                )
            }

            val expectedPk = entity.optJSONObject("primaryKey")?.optJSONArray("columnNames")?.strings()
            if (expectedPk != null) {
                val actualPk = actual.entries.filter { it.value.pk > 0 }
                    .sortedBy { it.value.pk }
                    .map { it.key }
                assertEquals("$context: table $table has the wrong primary key", expectedPk, actualPk)
            }

            val expectedIndices = entity.optJSONArray("indices").objects()
                .filter { it.optBoolean("unique", false) }
                .map { it.getJSONArray("columnNames").strings() }
            val actualIndices = uniqueIndexes(db, table)
            for (index in expectedIndices) {
                assertTrue(
                    "$context: table $table is missing the unique index on $index",
                    index in actualIndices
                )
            }
        }

        val actualTables = tableNames(db).filterNot { it in INTERNAL_TABLES || it.startsWith("sqlite_") }
        assertEquals(
            "$context: the migrated database has tables the exported schema does not describe",
            expectedTables,
            actualTables.toSet()
        )
    }

    /** The exported file wraps the schema in a `database` object; everything below reads that. */
    private fun readSchema(version: Int): JSONObject =
        JSONObject(File(schemaRoot(), "$version.json").readText()).getJSONObject("database")

    private fun schemaVersionsOnDisk(): List<Int> =
        schemaRoot().listFiles()
            ?.mapNotNull { it.name.removeSuffix(".json").toIntOrNull() }
            ?.sorted()
            ?: emptyList()

    /** The exported schemas live in the app module's `schemas` directory, which the JVM tests run beside. */
    private fun schemaRoot(): File {
        val start = File(System.getProperty("user.dir") ?: ".").absoluteFile
        val candidates = generateSequence(start) { it.parentFile }
            .flatMap { dir ->
                sequenceOf(File(dir, "schemas/$SCHEMA_DIR"), File(dir, "app/schemas/$SCHEMA_DIR"))
            }
            .toList()
        return candidates.firstOrNull { it.isDirectory }
            ?: throw AssertionError("Room schemas not found; looked in $candidates")
    }

    private fun tableNames(db: SupportSQLiteDatabase): List<String> =
        db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").use { cursor ->
            buildList { while (cursor.moveToNext()) add(cursor.getString(0)) }
        }

    private fun columns(db: SupportSQLiteDatabase, table: String): Map<String, Column> =
        db.query("PRAGMA table_info(`$table`)").use { cursor ->
            val name = cursor.getColumnIndexOrThrow("name")
            val type = cursor.getColumnIndexOrThrow("type")
            val notNull = cursor.getColumnIndexOrThrow("notnull")
            val pk = cursor.getColumnIndexOrThrow("pk")
            buildMap {
                while (cursor.moveToNext()) {
                    put(
                        cursor.getString(name),
                        Column(cursor.getString(type), cursor.getInt(notNull) != 0, cursor.getInt(pk))
                    )
                }
            }
        }

    private fun uniqueIndexes(db: SupportSQLiteDatabase, table: String): List<List<String>> {
        val names = db.query("PRAGMA index_list(`$table`)").use { cursor ->
            val name = cursor.getColumnIndexOrThrow("name")
            val unique = cursor.getColumnIndexOrThrow("unique")
            buildList { while (cursor.moveToNext()) if (cursor.getInt(unique) == 1) add(cursor.getString(name)) }
        }
        return names.map { index ->
            db.query("PRAGMA index_info(`$index`)").use { cursor ->
                val name = cursor.getColumnIndexOrThrow("name")
                buildList { while (cursor.moveToNext()) add(cursor.getString(name)) }
            }
        }
    }

    private data class Column(val type: String, val notNull: Boolean, val pk: Int)

    private fun JSONArray?.objects(): List<JSONObject> =
        if (this == null) emptyList() else (0 until length()).map { getJSONObject(it) }

    private fun JSONArray.strings(): List<String> = (0 until length()).map { getString(it) }
}
