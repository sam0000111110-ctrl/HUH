package com.example.data.local

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import com.example.calls.CallAdminAlertEntity
import com.example.calls.CallGovernanceConfigEntity
import com.example.calls.CallRecordEntity
import com.example.data.model.AppNotification
import com.example.data.model.PointTransaction
import com.example.data.model.UserProfile

@Database(
    entities = [
        UserProfile::class,
        PointTransaction::class,
        AppNotification::class,
        CallRecordEntity::class,
        CallGovernanceConfigEntity::class,
        CallAdminAlertEntity::class,
        PendingWriteEntity::class
    ],
    version = 14,
    exportSchema = true
)
abstract class AyerDatabase : RoomDatabase() {
    abstract fun userDao(): UserDao
    abstract fun transactionDao(): TransactionDao
    abstract fun notificationDao(): NotificationDao
    abstract fun callDao(): CallDao
    abstract fun pendingWriteDao(): PendingWriteDao

    companion object {
        @Volatile
        private var INSTANCE: AyerDatabase? = null

        val MIGRATION_8_9: Migration = object : Migration(8, 9) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE users ADD COLUMN uid TEXT NOT NULL DEFAULT ''")
                db.execSQL("ALTER TABLE users ADD COLUMN ageVerificationStatus TEXT NOT NULL DEFAULT 'UNVERIFIED'")
                db.execSQL("ALTER TABLE users ADD COLUMN dob TEXT")
                db.execSQL("ALTER TABLE users ADD COLUMN acceptedTermsAt INTEGER")
                db.execSQL("ALTER TABLE users ADD COLUMN acceptedPrivacyAt INTEGER")
                db.execSQL("ALTER TABLE users ADD COLUMN isAdmin INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE users ADD COLUMN profileVisibility TEXT NOT NULL DEFAULT 'PUBLIC'")
                db.execSQL("ALTER TABLE users ADD COLUMN directMessagePermission TEXT NOT NULL DEFAULT 'EVERYONE'")
            }
        }

        val MIGRATION_9_10: Migration = object : Migration(9, 10) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("DROP TABLE IF EXISTS secondary_profiles")
            }
        }

        val MIGRATION_10_11: Migration = object : Migration(10, 11) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'ACTIVE'")
                db.execSQL("ALTER TABLE users ADD COLUMN statusReason TEXT")
                db.execSQL("ALTER TABLE users ADD COLUMN adminRole TEXT NOT NULL DEFAULT 'NONE'")
                db.execSQL("ALTER TABLE users ADD COLUMN underageLocked INTEGER NOT NULL DEFAULT 0")
            }
        }

        /**
         * The offline write queue's table. Additive: nothing reads it unless the
         * `offlineWriteQueue` flag is on.
         */
        val MIGRATION_11_12: Migration = object : Migration(11, 12) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    "CREATE TABLE IF NOT EXISTS `pending_writes` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, " +
                        "`idempotencyKey` TEXT NOT NULL, `kind` TEXT NOT NULL, `payload` TEXT NOT NULL, " +
                        "`createdAtMs` INTEGER NOT NULL, `attempts` INTEGER NOT NULL, `nextAttemptAtMs` INTEGER NOT NULL)"
                )
                db.execSQL(
                    "CREATE UNIQUE INDEX IF NOT EXISTS `index_pending_writes_idempotencyKey` " +
                        "ON `pending_writes` (`idempotencyKey`)"
                )
            }
        }

        /**
         * The reason the age lock is on. The gate screen decides whether the lock is correctable
         * from this column, so it has to survive the write the profile sync performs; a value that
         * only exists in the object the repository built never reaches the screen.
         */
        val MIGRATION_12_13: Migration = object : Migration(12, 13) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE users ADD COLUMN underageLockedReason TEXT")
            }
        }

        // PROOF ONLY: a no-op 13 to 14 so a build generates a 14 schema that is not committed, which is
        // the state the room-schemas artifact exists to rescue. Never merge this branch.
        val MIGRATION_13_14: Migration = object : Migration(13, 14) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("SELECT 1")
            }
        }

        fun getDatabase(context: Context): AyerDatabase {
            return INSTANCE ?: synchronized(this) {
                val instance = Room.databaseBuilder(
                    context.applicationContext,
                    AyerDatabase::class.java,
                    "ayer_database"
                )
                    .addMigrations(
                        MIGRATION_8_9, MIGRATION_9_10, MIGRATION_10_11, MIGRATION_11_12, MIGRATION_12_13, MIGRATION_13_14
                    )
                    .build()
                INSTANCE = instance
                instance
            }
        }
    }
}
