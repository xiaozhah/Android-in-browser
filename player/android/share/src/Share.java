package io.github.xiaozhah.page;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Log;
import java.io.File;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.List;

/** Copies what is shared into its own folder and names it in the log, where the page finds it: "file TYPE PATH", then "done". */
public class Share extends Activity {
	static int number;

	@Override protected void onCreate(Bundle state) {
		super.onCreate(state);
		Intent i = getIntent();
		List<Uri> all = new ArrayList<>();
		if (Intent.ACTION_SEND_MULTIPLE.equals(i.getAction())) {
			List<Uri> list = i.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class);
			if (list != null) all.addAll(list);
		} else if (i.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class) != null) all.add(i.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class));
		String text = i.getStringExtra(Intent.EXTRA_TEXT);
		// The right to read the files is this activity's; the copying goes on after it has gone.
		var resolver = getApplicationContext().getContentResolver();
		File dir = new File(getFilesDir(), "shared");
		List<InputStream> streams = new ArrayList<>();
		List<String> names = new ArrayList<>(), types = new ArrayList<>();
		for (Uri u : all) {
			try {
				String name = null;
				try (Cursor c = resolver.query(u, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
					if (c != null && c.moveToFirst()) name = c.getString(0);
				} catch (RuntimeException e) {
					// It has no name.
				}
				streams.add(resolver.openInputStream(u));
				names.add((name == null ? "file" : name).replaceAll("[/\\s\\p{Cntrl}]+", "_"));
				String type = resolver.getType(u);
				types.add(type == null ? "application/octet-stream" : type);
			} catch (Exception e) {
				Log.w("PageShare", "not read: " + e);
			}
		}
		int base = number;
		number += streams.size();
		new Thread(() -> {
			for (int k = 0; k < streams.size(); k++) {
				try (InputStream in = streams.get(k)) {
					File to = new File(dir, base + k + "/" + names.get(k));
					to.getParentFile().mkdirs();
					Files.copy(in, to.toPath(), StandardCopyOption.REPLACE_EXISTING);
					Log.i("PageShare", "file " + types.get(k) + " " + to);
				} catch (Exception e) {
					Log.w("PageShare", "not copied: " + e);
				}
			}
			if (streams.isEmpty() && text != null) Log.i("PageShare", "text " + Uri.encode(text));
			Log.i("PageShare", "done");
		}).start();
		finish();
	}
}
