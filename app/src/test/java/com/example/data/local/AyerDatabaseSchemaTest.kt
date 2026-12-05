package com.example.data.local

import com.squareup.moshi.Moshi
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The committed Room schema is the baseline every future migration is written against.
 *
 * Room exports this JSON from the entities themselves, so it is only worth keeping if it is
 * current. Two things guard it: this test (the file exists, it is the version the database
 * declares, and it still describes the seven tables), and the CI step that fails when a build
 * regenerates a schema that differs from the committed one.
 */
class AyerDatabaseSchemaTest {

    private val adapter = Moshi.Builder().build().adapter(Map::class.java)

    private fun database(): Map<*, *> {
        val candidates = listOf(
            File("schemas/com.example.data.local.AyerDatabase/12.json"),
            File("app/schemas/com.example.data.local.AyerDatabase/12.json")
        )
        val file = candidates.firstOrNull { it.exists() }
            ?: error("Room schema not found. Looked in: ${candidates.joinToString { it.absolutePath }}")
        val root = adapter.fromJson(file.readText()) as Map<*, *>
        return root["database"] as Map<*, *>
    }

    private fun entities(): List<*> = database()["entities"] as List<*>

    @Test
    fun committedSchemaIsTheVersionTheDatabaseDeclares() {
        val db = database()
        assertEquals(12, (db["version"] as Double).toInt())
        assertTrue(
            "identity hash is empty, so Room could not have validated this schema",
            (db["identityHash"] as String).isNotBlank()
        )
    }

    @Test
    fun committedSchemaStillHasEveryTable() {
        val tables = entities().map { (it as Map<*, *>)["tableName"] as String }
        assertEquals(
            listOf(
                "call_admin_alerts",
                "call_governance_config",
                "call_records",
                "notifications",
                "pending_writes",
                "transactions",
                "users"
            ),
            tables.sorted()
        )
    }

    @Test
    fun everyTableInTheSchemaHasItsCreateStatement() {
        for (entity in entities()) {
            val table = entity as Map<*, *>
            assertTrue(
                "no createSql for ${table["tableName"]}",
                (table["createSql"] as String).isNotBlank()
            )
        }
    }
}
