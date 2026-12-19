#!/usr/bin/env python3
"""tc-anime as an app: the editors of tools/edit.py in a window of their own.

    python3 tools/app.py               open it
    python3 tools/app.py --install     also add it to the applications menu

Uses the system's GTK and WebKit (on Debian and Ubuntu: python3-gi,
gir1.2-webkit2-4.1). F11 is full screen, F12 the inspector.
"""
import pathlib
import sys
import threading

try:
    import gi
    gi.require_version("Gdk", "3.0")
    gi.require_version("Gtk", "3.0")
    gi.require_version("WebKit2", "4.1")
    from gi.repository import Gdk, Gio, GLib, Gtk, WebKit2
except (ImportError, ValueError) as e:
    sys.exit(f"The app needs GTK and WebKit (python3-gi, gir1.2-webkit2-4.1): {e}\n"
             "The editors also run in a browser: python3 tools/edit.py")

import edit

DATA = pathlib.Path(GLib.get_user_data_dir())
LAUNCHER = f"""[Desktop Entry]
Type=Application
Name=tc-anime
Comment=Make animated shows for a DiamondFire plot
Exec=python3 "{pathlib.Path(__file__).resolve()}"
Icon=applications-multimedia
Categories=Graphics;3DGraphics;
StartupWMClass=tc-anime
"""


def install():
    f = DATA / "applications/tc-anime.desktop"
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(LAUNCHER)
    print(f"added to the applications menu: {f}")


def window(home):
    win = Gtk.Window(title="tc-anime")
    win.set_default_size(1480, 900)
    # what the editors remember (hotbar, options) is kept between runs
    data = WebKit2.WebsiteDataManager(base_data_directory=str(DATA / "tc-anime"),
                                      base_cache_directory=str(pathlib.Path(GLib.get_user_cache_dir()) / "tc-anime"))
    view = WebKit2.WebView(web_context=WebKit2.WebContext.new_with_website_data_manager(data))
    s = view.get_settings()
    s.set_property("hardware-acceleration-policy", WebKit2.HardwareAccelerationPolicy.ALWAYS)
    s.set_property("enable-developer-extras", True)
    s.set_user_agent_with_application_details("tc-anime", "1")      # so the pages know Ctrl+W is theirs

    def permission(_, request):
        # walking around a scene takes the mouse; nothing else is needed
        if isinstance(request, WebKit2.PointerLockPermissionRequest):
            request.allow()
        else:
            request.deny()
        return True

    def navigate(_, decision, kind):
        if kind not in (WebKit2.PolicyDecisionType.NAVIGATION_ACTION, WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION):
            return False
        uri = decision.get_navigation_action().get_request().get_uri()
        if uri.startswith((home, "about:", "blob:")):
            return False
        decision.ignore()                   # other sites open in the browser
        if uri.startswith(("http://", "https://")):
            Gio.AppInfo.launch_default_for_uri(uri)
        return True

    def key(_, e):
        if e.keyval == Gdk.KEY_F11:
            full = win.get_window().get_state() & Gdk.WindowState.FULLSCREEN
            win.unfullscreen() if full else win.fullscreen()
        elif e.keyval == Gdk.KEY_F12:
            view.get_inspector().show()
        else:
            return False
        return True

    view.connect("permission-request", permission)
    view.connect("decide-policy", navigate)
    view.connect("notify::title", lambda *_: win.set_title(view.get_title() or "tc-anime"))
    view.connect("close", lambda *_: win.destroy())
    win.connect("key-press-event", key)
    # ask the page first: it may hold changes that aren't saved
    win.connect("delete-event", lambda *_: (view.try_close(), True)[1])
    win.connect("destroy", Gtk.main_quit)
    win.add(view)
    win.show_all()
    view.load_uri(home)
    view.grab_focus()


def main():
    if "--install" in sys.argv:
        install()
    GLib.set_prgname("tc-anime")
    try:
        srv = edit.serve()
    except OSError:                         # the port is taken: any free one
        srv = edit.serve(0)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    window(f"http://localhost:{srv.server_port}/")
    Gtk.main()


if __name__ == "__main__":
    main()
