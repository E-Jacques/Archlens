package dev.archlens.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Garde le jeton GitHub, chiffré par une clé qui ne sort pas du Keystore du téléphone. */
final class Vault {
    private static final String STORE = "AndroidKeyStore", ALIAS = "github", AES = "AES/GCM/NoPadding";
    private final SharedPreferences prefs;

    Vault(Context c) { prefs = c.getSharedPreferences("vault", Context.MODE_PRIVATE); }

    private static SecretKey key() throws GeneralSecurityException, java.io.IOException {
        KeyStore ks = KeyStore.getInstance(STORE);
        ks.load(null);
        if (ks.getKey(ALIAS, null) instanceof SecretKey k) return k;
        KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE);
        g.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return g.generateKey();
    }

    synchronized void put(String token) {
        try {
            Cipher c = Cipher.getInstance(AES);
            c.init(Cipher.ENCRYPT_MODE, key());
            byte[] sealed = c.doFinal(token.getBytes(StandardCharsets.UTF_8));
            prefs.edit().putString("iv", Base64.encodeToString(c.getIV(), Base64.NO_WRAP)).putString("token", Base64.encodeToString(sealed, Base64.NO_WRAP)).apply();
        } catch (GeneralSecurityException | java.io.IOException e) {
            throw new IllegalStateException("Le coffre du téléphone est indisponible", e);
        }
    }

    /** Le jeton, ou null s'il n'y en a pas ou si la clé a été perdue. */
    synchronized String get() {
        String iv = prefs.getString("iv", null), token = prefs.getString("token", null);
        if (iv == null || token == null) return null;
        try {
            Cipher c = Cipher.getInstance(AES);
            c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)));
            return new String(c.doFinal(Base64.decode(token, Base64.NO_WRAP)), StandardCharsets.UTF_8);
        } catch (GeneralSecurityException | java.io.IOException | IllegalArgumentException e) {
            clear();
            return null;
        }
    }

    synchronized void clear() { prefs.edit().clear().apply(); }
}
