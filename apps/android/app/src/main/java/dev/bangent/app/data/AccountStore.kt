package dev.bangent.app.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import java.security.KeyStore
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@Serializable
internal class SavedAccount(val origin: String, val email: String, val cookies: List<StoredCookie>)

@Serializable
internal data class SavedAccounts(
    val activeOrigin: String? = null,
    val entries: List<SavedAccount> = emptyList(),
    val strictOrigins: Set<String> = emptySet(),
) {
    fun withAccount(account: SavedAccount) = copy(
        activeOrigin = account.origin,
        entries = if (entries.any { it.origin == account.origin }) {
            entries.map { if (it.origin == account.origin) account else it }
        } else entries + account,
    )

    fun withoutAccount(origin: String) = copy(
        activeOrigin = activeOrigin.takeUnless { it == origin },
        entries = entries.filterNot { it.origin == origin },
    )
}

internal interface AccountStore {
    fun load(): SavedAccounts
    fun save(accounts: SavedAccounts)
}

internal class EncryptedAccountStore(context: Context, private val legacy: AppPreferences) : AccountStore {
    private val prefs = context.getSharedPreferences("bangent_accounts", Context.MODE_PRIVATE)
    private val keyStore by lazy { KeyStore.getInstance("AndroidKeyStore").apply { load(null) } }

    override fun load(): SavedAccounts {
        val encoded = prefs.getString(ACCOUNTS, null)
        if (encoded == null) {
            val imported = legacy.legacyAccounts()
            if (imported.entries.isNotEmpty()) save(imported)
            legacy.removeLegacyAccounts()
            return imported
        }
        legacy.removeLegacyAccounts()
        return try {
            val bytes = Base64.decode(encoded, Base64.NO_WRAP)
            val key = keyStore.getKey(KEY, null) as? SecretKey ?: return reset()
            val cipher = Cipher.getInstance(CIPHER).apply {
                init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes.copyOfRange(0, IV_BYTES)))
            }
            val plaintext = cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES)
            AppPreferences.json.decodeFromString<SavedAccounts>(plaintext.decodeToString())
        } catch (_: KeyPermanentlyInvalidatedException) {
            reset()
        } catch (_: AEADBadTagException) {
            reset()
        } catch (_: SerializationException) {
            reset()
        } catch (_: IllegalArgumentException) {
            reset()
        }
    }

    private fun reset(): SavedAccounts {
        keyStore.deleteEntry(KEY)
        check(prefs.edit().remove(ACCOUNTS).commit())
        return SavedAccounts()
    }

    override fun save(accounts: SavedAccounts) {
        val cipher = Cipher.getInstance(CIPHER).apply { init(Cipher.ENCRYPT_MODE, encryptionKey()) }
        val plaintext = AppPreferences.json.encodeToString(accounts).encodeToByteArray()
        val encrypted = Base64.encodeToString(cipher.iv + cipher.doFinal(plaintext), Base64.NO_WRAP)
        check(prefs.edit().putString(ACCOUNTS, encrypted).commit())
    }

    private fun encryptionKey(): SecretKey = keyStore.getKey(KEY, null) as? SecretKey
        ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(
                KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build(),
            )
            generateKey()
        }

    private companion object {
        const val ACCOUNTS = "accounts"
        const val KEY = "bangent.accounts.v1"
        const val CIPHER = "AES/GCM/NoPadding"
        const val IV_BYTES = 12
    }
}
