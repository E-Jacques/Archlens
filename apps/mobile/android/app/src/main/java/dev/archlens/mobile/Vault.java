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

/** Garde un jeton par forge, chiffré par une clé qui ne sort pas du Keystore du téléphone. */
final class Vault {
    private static final String STORE = "AndroidKeyStore", ALIAS = "github", AES = "AES/GCM/NoPadding";
    private final SharedPreferences prefs;

    /** GitHub garde ses clés d'origine : le jeton posé par une version précédente reste valable. */
    private static String at(String name, String forge) { return forge.equals("github.com") ? name : name + " " + forge; }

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

    synchronized void put(String forge, String token) {
        try {
            Cipher c = Cipher.getInstance(AES);
            c.init(Cipher.ENCRYPT_MODE, key());
            byte[] sealed = c.doFinal(token.getBytes(StandardCharsets.UTF_8));
            prefs.edit().putString(at("iv", forge), Base64.encodeToString(c.getIV(), Base64.NO_WRAP)).putString(at("token", forge), Base64.encodeToString(sealed, Base64.NO_WRAP)).apply();
        } catch (GeneralSecurityException | java.io.IOException e) {
            throw new IllegalStateException("Le coffre du téléphone est indisponible", e);
        }
    }

    /** Le jeton, ou null s'il n'y en a pas ou si la clé a été perdue. */
    synchronized String get(String forge) {
        String iv = prefs.getString(at("iv", forge), null), token = prefs.getString(at("token", forge), null);
        if (iv == null || token == null) return null;
        try {
            Cipher c = Cipher.getInstance(AES);
            c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)));
            return new String(c.doFinal(Base64.decode(token, Base64.NO_WRAP)), StandardCharsets.UTF_8);
        } catch (GeneralSecurityException | java.io.IOException | IllegalArgumentException e) {
            clear(forge);
            return null;
        }
    }

    synchronized void clear(String forge) { prefs.edit().remove(at("iv", forge)).remove(at("token", forge)).apply(); }
}
