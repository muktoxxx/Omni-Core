package app.omnicore.mobile;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.util.Base64;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.MessageDigest;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Vault sync folder access through the Storage Access Framework.
 *
 * The user picks their Obsidian vault folder once (internal storage or SD
 * card) in the system picker; Android persists read/write access to that one
 * folder tree, so no broad storage permission is ever requested. The web side
 * (app/vaultSync.ts + lib/vaultSync.ts) owns the merge logic; this plugin is
 * only a file window: list (with sha256), read, write, all path-checked.
 * Hidden folders (.obsidian, .trash, .git, ...) never leave the device, and
 * there is no delete: sync v1 never removes a file.
 */
@CapacitorPlugin(name = "VaultSync")
public class VaultSyncPlugin extends Plugin {

    public static final String PREFS = "omnicore_vault_sync";
    private static final long MAX_FILE_BYTES = 10L * 1024 * 1024;
    private static final int MAX_FILES = 10_000;
    private static final int MAX_DEPTH = 32;
    private static final Set<String> EXTENSIONS = new HashSet<>();
    private static final Set<String> IGNORED_DIRS = new HashSet<>();
    static {
        for (String e : new String[] {"md", "txt", "png", "jpg", "jpeg", "gif", "webp", "svg",
                "pdf", "json", "mp3", "m4a", "wav", "ogg", "mp4", "mov"}) EXTENSIONS.add(e);
        for (String d : new String[] {".obsidian", ".trash", ".git", "node_modules", ".omnicore"}) IGNORED_DIRS.add(d);
    }

    // ------------------------------------------------------------ folder pick
    @PluginMethod
    public void pickFolder(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, intent, "folderPicked");
    }

    @ActivityCallback
    private void folderPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            call.reject("No folder was chosen.");
            return;
        }
        Uri uri = data.getData();
        try {
            int flags = data.getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION
                    | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            getContext().getContentResolver().takePersistableUriPermission(uri, flags);
        } catch (SecurityException e) {
            call.reject("Android did not grant lasting access to that folder. Pick it again.");
            return;
        }
        String name = displayName(uri);
        prefs().edit().putString("uri", uri.toString()).putString("name", name).apply();
        JSObject ret = new JSObject();
        ret.put("uri", uri.toString());
        ret.put("name", name);
        call.resolve(ret);
    }

    @PluginMethod
    public void getFolder(PluginCall call) {
        String uri = prefs().getString("uri", "");
        JSObject ret = new JSObject();
        ret.put("uri", uri);
        ret.put("name", prefs().getString("name", ""));
        ret.put("granted", !uri.isEmpty() && hasGrant(Uri.parse(uri)));
        call.resolve(ret);
    }

    /** Forget the folder and hand the access back. No file is touched. */
    @PluginMethod
    public void clearFolder(PluginCall call) {
        String uri = prefs().getString("uri", "");
        if (!uri.isEmpty()) {
            try {
                getContext().getContentResolver().releasePersistableUriPermission(Uri.parse(uri),
                        Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            } catch (Exception ignored) { /* already gone */ }
        }
        prefs().edit().clear().apply();
        call.resolve();
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private boolean hasGrant(Uri uri) {
        for (UriPermission p : getContext().getContentResolver().getPersistedUriPermissions()) {
            if (p.getUri().equals(uri) && p.isReadPermission() && p.isWritePermission()) return true;
        }
        return false;
    }

    private Uri treeUri() throws Exception {
        String uri = prefs().getString("uri", "");
        if (uri.isEmpty()) throw new Exception("No vault folder is chosen on this device.");
        Uri tree = Uri.parse(uri);
        if (!hasGrant(tree)) throw new Exception("Access to the vault folder was lost. Choose the folder again in Settings.");
        return tree;
    }

    private String displayName(Uri tree) {
        try {
            Uri doc = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
            try (Cursor c = getContext().getContentResolver().query(doc,
                    new String[] { DocumentsContract.Document.COLUMN_DISPLAY_NAME }, null, null, null)) {
                if (c != null && c.moveToFirst() && !c.isNull(0)) return c.getString(0);
            }
        } catch (Exception ignored) { /* fall through to the uri tail */ }
        String tail = tree.getLastPathSegment();
        return tail == null ? "Vault folder" : tail;
    }

    // ------------------------------------------------------------ file window
    private static class Child {
        String docId;
        String name;
        String mime;
        long mtime;
        long size;
    }

    private List<Child> children(Uri tree, String parentDocId) {
        List<Child> out = new ArrayList<>();
        Uri uri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentDocId);
        String[] cols = {
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED,
            DocumentsContract.Document.COLUMN_SIZE,
        };
        try (Cursor c = getContext().getContentResolver().query(uri, cols, null, null, null)) {
            if (c == null) return out;
            int idI = c.getColumnIndex(cols[0]);
            int nameI = c.getColumnIndex(cols[1]);
            int mimeI = c.getColumnIndex(cols[2]);
            int mtimeI = c.getColumnIndex(cols[3]);
            int sizeI = c.getColumnIndex(cols[4]);
            while (c.moveToNext()) {
                Child child = new Child();
                child.docId = idI >= 0 ? c.getString(idI) : null;
                child.name = nameI >= 0 ? c.getString(nameI) : null;
                child.mime = mimeI >= 0 ? c.getString(mimeI) : null;
                child.mtime = mtimeI >= 0 && !c.isNull(mtimeI) ? c.getLong(mtimeI) : 0;
                child.size = sizeI >= 0 && !c.isNull(sizeI) ? c.getLong(sizeI) : -1;
                if (child.docId != null && child.name != null) out.add(child);
            }
        }
        return out;
    }

    private Child findChild(Uri tree, String parentDocId, String name) {
        for (Child child : children(tree, parentDocId)) {
            if (child.name.equals(name)) return child;
        }
        return null;
    }

    private static String extension(String name) {
        int dot = name.lastIndexOf('.');
        return dot > 0 ? name.substring(dot + 1).toLowerCase(Locale.ROOT) : "";
    }

    /** Same rules as the server: relative, no hidden segments, allow-listed type. */
    private static String[] checkPath(String path) throws Exception {
        if (path == null || path.isEmpty() || path.length() > 500
                || path.contains("\\") || path.startsWith("/")) {
            throw new Exception("That file path cannot sync.");
        }
        String[] segments = path.split("/");
        for (String seg : segments) {
            if (seg.isEmpty() || seg.equals(".") || seg.equals("..")
                    || seg.startsWith(".") || IGNORED_DIRS.contains(seg) || seg.length() > 200) {
                throw new Exception("That file path cannot sync.");
            }
        }
        if (!EXTENSIONS.contains(extension(segments[segments.length - 1]))) {
            throw new Exception("That file type does not sync.");
        }
        return segments;
    }

    private byte[] readBytes(Uri tree, String docId) throws Exception {
        Uri doc = DocumentsContract.buildDocumentUriUsingTree(tree, docId);
        ContentResolver resolver = getContext().getContentResolver();
        try (InputStream in = resolver.openInputStream(doc)) {
            if (in == null) throw new Exception("Could not open the file in the vault folder.");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                if (out.size() > MAX_FILE_BYTES) throw new Exception("File is larger than 10 MB and does not sync.");
            }
            return out.toByteArray();
        }
    }

    private static String sha256(byte[] data) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(data);
        StringBuilder sb = new StringBuilder();
        for (byte b : digest) sb.append(String.format(Locale.ROOT, "%02x", b));
        return sb.toString();
    }

    @PluginMethod
    public void listFiles(PluginCall call) {
        new Thread(() -> {
            try {
                Uri tree = treeUri();
                JSArray files = new JSArray();
                JSArray skipped = new JSArray();
                // Stack of {docId, relative path, depth}; visited ids stop provider loops.
                ArrayDeque<Object[]> stack = new ArrayDeque<>();
                stack.push(new Object[] { DocumentsContract.getTreeDocumentId(tree), "", 0 });
                Set<String> visited = new HashSet<>();
                while (!stack.isEmpty()) {
                    Object[] item = stack.pop();
                    String docId = (String) item[0];
                    String rel = (String) item[1];
                    int depth = (Integer) item[2];
                    if (!visited.add(docId) || depth > MAX_DEPTH) continue;
                    for (Child child : children(tree, docId)) {
                        if (child.name.startsWith(".") || IGNORED_DIRS.contains(child.name)) continue;
                        String childRel = rel.isEmpty() ? child.name : rel + "/" + child.name;
                        if (DocumentsContract.Document.MIME_TYPE_DIR.equals(child.mime)) {
                            stack.push(new Object[] { child.docId, childRel, depth + 1 });
                        } else if (EXTENSIONS.contains(extension(child.name))) {
                            if (files.length() >= MAX_FILES) {
                                call.reject("Vault folder has more than " + MAX_FILES + " syncable files.");
                                return;
                            }
                            if (child.size > MAX_FILE_BYTES) {
                                skipped.put(childRel);
                                continue;
                            }
                            try {
                                byte[] data = readBytes(tree, child.docId);
                                JSObject file = new JSObject();
                                file.put("path", childRel);
                                file.put("hash", sha256(data));
                                file.put("mtime", child.mtime);
                                file.put("size", data.length);
                                files.put(file);
                            } catch (Exception e) {
                                skipped.put(childRel);
                            }
                        }
                    }
                }
                JSObject ret = new JSObject();
                ret.put("files", files);
                ret.put("skipped", skipped);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? "Could not read the vault folder." : e.getMessage());
            }
        }).start();
    }

    @PluginMethod
    public void readFile(PluginCall call) {
        new Thread(() -> {
            try {
                Uri tree = treeUri();
                String[] segments = checkPath(call.getString("path", ""));
                String parent = DocumentsContract.getTreeDocumentId(tree);
                Child found = null;
                for (String seg : segments) {
                    found = findChild(tree, parent, seg);
                    if (found == null) throw new Exception("That file is not in the vault folder.");
                    parent = found.docId;
                }
                JSObject ret = new JSObject();
                ret.put("dataBase64", Base64.encodeToString(readBytes(tree, found.docId), Base64.NO_WRAP));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? "Could not read that file." : e.getMessage());
            }
        }).start();
    }

    private static String mimeFor(String name) {
        switch (extension(name)) {
            case "md": return "text/markdown";
            case "txt": return "text/plain";
            case "png": return "image/png";
            case "jpg": case "jpeg": return "image/jpeg";
            case "gif": return "image/gif";
            case "webp": return "image/webp";
            case "svg": return "image/svg+xml";
            case "pdf": return "application/pdf";
            case "json": return "application/json";
            case "mp3": return "audio/mpeg";
            case "m4a": return "audio/mp4";
            case "wav": return "audio/wav";
            case "ogg": return "audio/ogg";
            case "mp4": return "video/mp4";
            case "mov": return "video/quicktime";
            default: return "application/octet-stream";
        }
    }

    /** Create a child and insist the provider kept the exact name (no "name (1).md"). */
    private String createChild(Uri tree, String parentDocId, String mime, String name) throws Exception {
        ContentResolver resolver = getContext().getContentResolver();
        Uri parent = DocumentsContract.buildDocumentUriUsingTree(tree, parentDocId);
        Uri created = DocumentsContract.createDocument(resolver, parent, mime, name);
        if (created == null) throw new Exception("Could not create " + name + " in the vault folder.");
        String docId = DocumentsContract.getDocumentId(created);
        Child check = findChild(tree, parentDocId, name);
        if (check == null || !check.docId.equals(docId)) {
            try { DocumentsContract.deleteDocument(resolver, created); } catch (Exception ignored) { /* best effort */ }
            throw new Exception("The folder provider renamed " + name + "; sync stopped instead of writing the wrong file.");
        }
        return docId;
    }

    @PluginMethod
    public void writeFile(PluginCall call) {
        new Thread(() -> {
            try {
                Uri tree = treeUri();
                String[] segments = checkPath(call.getString("path", ""));
                byte[] data = Base64.decode(call.getString("dataBase64", ""), Base64.DEFAULT);
                if (data.length > MAX_FILE_BYTES) throw new Exception("File is larger than 10 MB and does not sync.");

                String parent = DocumentsContract.getTreeDocumentId(tree);
                for (int i = 0; i < segments.length - 1; i++) {
                    Child dir = findChild(tree, parent, segments[i]);
                    if (dir == null) {
                        parent = createChild(tree, parent, DocumentsContract.Document.MIME_TYPE_DIR, segments[i]);
                    } else if (DocumentsContract.Document.MIME_TYPE_DIR.equals(dir.mime)) {
                        parent = dir.docId;
                    } else {
                        throw new Exception(segments[i] + " is a file, not a folder, in the vault folder.");
                    }
                }
                String name = segments[segments.length - 1];
                Child existing = findChild(tree, parent, name);
                String docId = existing != null ? existing.docId : createChild(tree, parent, mimeFor(name), name);
                Uri doc = DocumentsContract.buildDocumentUriUsingTree(tree, docId);
                // "wt" truncates first, so a shorter new version leaves no tail behind.
                try (OutputStream out = getContext().getContentResolver().openOutputStream(doc, "wt")) {
                    if (out == null) throw new Exception("Could not write " + name + " in the vault folder.");
                    out.write(data);
                    out.flush();
                }
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? "Could not write that file." : e.getMessage());
            }
        }).start();
    }
}
