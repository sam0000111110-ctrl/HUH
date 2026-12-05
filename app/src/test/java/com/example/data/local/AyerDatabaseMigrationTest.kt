package com.example.data.local

import androidx.room.AutoMigrationSpec
import androidx.room.Database
import androidx.room.testing.MigrationTestHelper
import androidx.sqlite.db.SupportSQLiteDatabase
import androidx.sqlite.db.framework.FrameworkSQLiteOpenHelperFactory
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Runs the database migrations against real SQLite and lets Room validate the result against the
 * committed schema JSON, so a migration that produces a schema different from the exported one
 * fails here instead of on a user's phone.
 *
 * Adding a migration is a two-part change: declare it in [AyerDatabase] and add it to
 * [MIGRATIONS] below. As soon as both endpoint schema files are committed, the loop in
 * [everyMigrationWhoseSchemasAreCommittedIsValidated] picks it up with no other edit.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AyerDatabaseMigrationTest {

    private companion object {
        const val SCHEMA_ASSET_DIR = "com.example.data.local.AyerDatabase"

        /** Every migration the database ships, oldest first. */
        val MIGRATIONS = listOf(
            AyerDatabase.MIGRATION_8_9,
            AyerDatabase.MIGRATION_9_10,
            AyerDatabase.MIGRATION_10_11,
            AyerDatabase.MIGRATION_11_12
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
    }

    private lateinit var helper: MigrationTestHelper
    private val opened = mutableListOf<SupportSQLiteDatabase>()

    @Before
    fun setUp() {
        helper = MigrationTestHelper(
            InstrumentationRegistry.getInstrumentation(),
            AyerDatabase::class.java,
            emptyList<AutoMigrationSpec>(),
            FrameworkSQLiteOpenHelperFactory()
        )
    }

    @After
    fun tearDown() {
        opened.forEach { runCatching { it.close() } }
        opened.clear()
    }

    @Test
    fun migratesFrom11To12AndCreatesThePendingWritesQueue() {
        helper.createDatabase("migration-11-12.db", 11).close()

        val db = migrate("migration-11-12.db", 11, 12, AyerDatabase.MIGRATION_11_12)

        assertTrue(
            "pending_writes is missing after migrating 11 -> 12; the offline write queue would " +
                "crash on first use",
            "pending_writes" in tableNames(db)
        )
        assertEquals(
            "pending_writes columns do not match PendingWriteEntity",
            PENDING_WRITES_COLUMNS,
            columnNames(db, "pending_writes")
        )
        assertTrue(
            "the idempotency key has no unique index, so a retried write could be queued twice",
            uniqueIndexesOn(db, "pending_writes").any { index ->
                db.query("PRAGMA index_info(`$index`)").use { cursor ->
                    val columns = buildList {
                        while (cursor.moveToNext()) add(cursor.getString(cursor.getColumnIndexOrThrow("name")))
                    }
                    columns == listOf("idempotencyKey")
                }
            }
        )
    }

    @Test
    fun everyMigrationWhoseSchemasAreCommittedIsValidated() {
        val onDisk = schemaVersionsOnDisk()
        val validated = mutableListOf<String>()

        for (migration in MIGRATIONS) {
            val from = migration.startVersion
            val to = migration.endVersion
            if (from !in onDisk || to !in onDisk) continue

            val name = "migration-$from-$to.db"
            helper.createDatabase(name, from).close()
            migrate(name, from, to, migration)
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

    @Test
    fun theCurrentDatabaseVersionHasACommittedSchema() {
        val declared = AyerDatabase::class.java.getAnnotation(Database::class.java)
            ?: error("AyerDatabase is not annotated with @Database")
        assertTrue(
            "version $declared has no committed schema, so the next migration cannot be tested " +
                "against it; run a build that exports it and commit the JSON",
            declared.version in schemaVersionsOnDisk()
        )
    }

    /** Migrates, lets Room validate the result against the schema JSON, and remembers it for teardown. */
    private fun migrate(
        name: String,
        from: Int,
        to: Int,
        migration: androidx.room.migration.Migration
    ): SupportSQLiteDatabase {
        val db = helper.runMigrationsAndValidate(name, to, true, migration)
        opened += db
        return db
    }

    private fun schemaVersionsOnDisk(): List<Int> =
        InstrumentationRegistry.getInstrumentation().context.assets
            .list(SCHEMA_ASSET_DIR)
            ?.mapNotNull { it.removeSuffix(".json").toIntOrNull() }
            ?.sorted()
            ?: emptyList()

    private fun tableNames(db: SupportSQLiteDatabase): List<String> =
        db.query("SELECT name FROM sqlite_master WHERE type = 'table'").use { cursor ->
            buildList {
                while (cursor.moveToNext()) add(cursor.getString(0))
            }
        }

    private fun columnNames(db: SupportSQLiteDatabase, table: String): List<String> =
        db.query("PRAGMA table_info(`$table`)").use { cursor ->
            buildList {
                while (cursor.moveToNext()) add(cursor.getString(cursor.getColumnIndexOrThrow("name")))
            }
        }

    private fun uniqueIndexesOn(db: SupportSQLiteDatabase, table: String): List<String> =
        db.query("PRAGMA index_list(`$table`)").use { cursor ->
            buildList {
                while (cursor.moveToNext()) {
                    val unique = cursor.getInt(cursor.getColumnIndexOrThrow("unique"))
                    if (unique == 1) add(cursor.getString(cursor.getColumnIndexOrThrow("name")))
                }
            }
        }
}
