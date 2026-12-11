// The settings window of VR Workspace ("Settings" in its top bar menu, or the Extensions app).
// Nothing is kept here: all settings live in the server (server.js). The window asks it for them twice a second
// and sends every change at once, so it shows the same as the headset and the browser control page.
import Adw from 'gi://Adw'
import Gdk from 'gi://Gdk'
import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import Gtk from 'gi://Gtk'
import Pango from 'gi://Pango'
import PangoCairo from 'gi://PangoCairo'
import { ExtensionPreferences, gettext as _ } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js'
import { http, load, talk, power, settingsOnly } from './link.js'
import { qr } from './qr.js'

const CSS = `
  .vr-card { padding: 6px; border-radius: 12px; }
  .vr-card.vr-current { background: alpha(@accent_bg_color, 0.3); }
  .vr-delete { opacity: 0; transition: opacity 150ms; }
  .vr-cell:hover .vr-delete, .vr-delete:focus-visible { opacity: 1; }
  .vr-thumb { border-radius: 8px; background: black; }
  .vr-qr { border-radius: 12px; }
  .vr-key { padding: 2px 9px; border-radius: 6px; border: 1px solid alpha(currentColor, 0.3); border-bottom-width: 2px; font-size: 0.9em; }
`
const VIDEO = /\.(mp4|webm|mov)$/i

export default class VrWorkspacePrefs extends ExtensionPreferences {
  fillPreferencesWindow(window) {
    const session = http()
    const shows = {} // settings key -> function that puts the server's value into its control
    const touched = {} // settings key -> when it was changed here: an answer that was already on its way must not pull it back
    let applying = false // values from the server are being put into the controls: those changes are not the user's
    const change = (key, value) => {
      if (applying) return
      touched[key] = Date.now()
      talk(session, '/params', { [key]: value })
    }
    const fromServer = work => { applying = true; try { work() } finally { applying = false } }

    // Rows. `spec` is [default, min, max, step] as the server gives it.
    // A number: a slider for the hand and a field with +/- for the exact value, both on one adjustment.
    const number = (key, [, min, max, step], title, subtitle = '') => {
      const digits = (String(step).split('.')[1] ?? '').length
      const adjustment = new Gtk.Adjustment({ lower: min, upper: max, step_increment: step, page_increment: step * 10 })
      const slider = new Gtk.Scale({ adjustment, draw_value: false, width_request: 170, valign: Gtk.Align.CENTER })
      // A wheel turned over a slider changes its value, so scrolling the page would change settings on the way:
      // over a slider the wheel scrolls the page, as everywhere else.
      const wheel = new Gtk.EventControllerScroll({ flags: Gtk.EventControllerScrollFlags.VERTICAL, propagation_phase: Gtk.PropagationPhase.CAPTURE })
      wheel.connect('scroll', (_wheel, _dx, dy) => {
        const page = slider.get_ancestor(Gtk.ScrolledWindow.$gtype)?.vadjustment
        if (page) page.value += wheel.get_unit() === Gdk.ScrollUnit.SURFACE ? dy : dy * page.page_size ** (2 / 3) // a wheel click: GTK's own step
        return true
      })
      slider.add_controller(wheel)
      const row = new Adw.ActionRow({ title, subtitle })
      row.add_suffix(slider)
      row.add_suffix(new Gtk.SpinButton({ adjustment, digits, numeric: true, width_chars: 5, valign: Gtk.Align.CENTER })) // one width: the sliders line up
      adjustment.connect('value-changed', () => {
        if (applying) return
        const value = +(Math.round(adjustment.value / step) * step).toFixed(digits) // the slider stops between steps
        if (Math.abs(value - adjustment.value) > 1e-9) adjustment.value = value // which brings us here again
        else change(key, value)
      })
      shows[key] = value => { if (Math.abs(adjustment.value - value) > step / 100) adjustment.value = value }
      return row
    }
    const toggle = (key, title, subtitle = '') => {
      const row = new Adw.SwitchRow({ title, subtitle })
      row.connect('notify::active', () => change(key, row.active))
      shows[key] = value => { if (row.active !== !!value) row.active = !!value }
      return row
    }
    const colour = (key, title, subtitle = '') => { // a colour, kept as #rrggbb
      const button = new Gtk.ColorDialogButton({ dialog: new Gtk.ColorDialog({ with_alpha: false }), valign: Gtk.Align.CENTER })
      const hex = rgba => '#' + [rgba.red, rgba.green, rgba.blue].map(c => Math.round(c * 255).toString(16).padStart(2, '0')).join('')
      button.connect('notify::rgba', () => change(key, hex(button.rgba)))
      shows[key] = value => {
        const rgba = new Gdk.RGBA()
        if (rgba.parse(value) && hex(rgba) !== hex(button.rgba)) button.rgba = rgba
      }
      const row = new Adw.ActionRow({ title, subtitle })
      row.add_suffix(button)
      return row
    }
    const action = (title, subtitle, label, run, style) => {
      const button = new Gtk.Button({ label, valign: Gtk.Align.CENTER, css_classes: style ? [style] : [] })
      button.connect('clicked', run)
      const row = new Adw.ActionRow({ title, subtitle, activatable_widget: button })
      row.add_suffix(button)
      return row
    }
    const group = (page, properties, ...rows) => {
      const box = new Adw.PreferencesGroup(properties)
      for (const row of rows) box.add(row)
      page.add(box)
      return box
    }
    // Tabs on a page: linked buttons over groups of the page, each group shown while its tab is chosen (and its own
    // condition holds). Not a Gtk.Stack: a preferences group inside one did not wrap its text and widened the window.
    const tabbed = (page, ...names) => {
      const buttons = names.map((label, i) => new Gtk.ToggleButton({ label, active: i === 0 }))
      for (const button of buttons.slice(1)) button.group = buttons[0]
      const box = new Gtk.Box({ css_classes: ['linked'], halign: Gtk.Align.CENTER })
      for (const button of buttons) box.append(button)
      group(page, {}, box)
      const parts = [] // [group, its tab, its condition]
      const show = () => { for (const [part, tab, when] of parts) part.visible = buttons[tab].active && when() }
      for (const button of buttons) button.connect('toggled', show)
      return { show, add: (tab, part, when = () => true) => (parts.push([part, tab, when]), show(), part) }
    }
    const code = text => { // a QR code
      const dark = qr(text), cells = dark.length + 8 // with a white margin of four modules, which scanners need
      const area = new Gtk.DrawingArea({ content_width: cells * 5, content_height: cells * 5 })
      area.set_draw_func((_area, cr, width) => {
        const cell = width / cells
        cr.setSourceRGB(1, 1, 1)
        cr.paint()
        cr.setSourceRGB(0, 0, 0)
        dark.forEach((row, y) => row.forEach((on, x) => on && cr.rectangle((x + 4) * cell, (y + 4) * cell, cell, cell)))
        cr.fill()
        cr.$dispose()
      })
      return new Adw.Bin({ child: area, halign: Gtk.Align.CENTER, margin_top: 6, margin_bottom: 12, overflow: Gtk.Overflow.HIDDEN, css_classes: ['vr-qr'] })
    }

    // ---- Connect: always there, the other pages come when the server has told the ranges of the settings
    const connect = new Adw.PreferencesPage({ title: _('Connect'), icon_name: 'phone-symbolic' })
    window.add(connect)
    const run = new Adw.SwitchRow({ title: 'VR Workspace' })
    let wanted = null // { on, until }: the switch was just used and the server needs a moment to follow
    let failed = false
    run.connect('notify::active', () => {
      if (applying) return
      failed = false
      wanted = { on: run.active, until: Date.now() + (run.active ? 10000 : 3000) }
      try {
        power(run.active)
      } catch (e) { // no systemctl
        window.add_toast(new Adw.Toast({ title: e.message }))
      }
    })
    const start = group(connect, {}, run)
    const showPower = answer => { // the server's answer while VR Workspace is on, else null
      const running = !!answer
      start.description = running ? '' : _('Switch it on to connect the phone: its code appears here. The settings can be changed before that.')
      if (wanted && (running === wanted.on || Date.now() > wanted.until)) {
        failed = wanted.on && !running
        wanted = null
      }
      if (!wanted) fromServer(() => run.active = running)
      run.subtitle = wanted ? (wanted.on ? _('Starting…') : _('Stopping…'))
        : failed ? _('Did not start. Run ./setup.sh in the VR Workspace folder once; the reason is in: journalctl --user -u vr-workspace')
          : !running ? _('Off')
            : answer.phoneOnline ? _('Phone connected: changes are seen in the headset at once') : _('On, waiting for the phone')
    }

    let host, pages // what the server told once; the pages built from it
    let running = false, showWays = () => {} // whether VR Workspace is on; shows the groups of the chosen way to connect
    let redraw = () => {} // draws the map of the monitors again
    const build = settings => {
      const display = Gdk.Display.get_default()
      const css = new Gtk.CssProvider()
      css.load_from_string(CSS)
      Gtk.StyleContext.add_provider_for_display(display, css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)

      const copy = new Gtk.Button({ icon_name: 'edit-copy-symbolic', tooltip_text: _('Copy'), valign: Gtk.Align.CENTER, css_classes: ['flat'] })
      copy.connect('clicked', () => {
        display.get_clipboard().set(host.phone)
        window.add_toast(new Adw.Toast({ title: _('Link copied') }))
      })
      const link = new Adw.ActionRow({ title: _('Link'), subtitle: GLib.markup_escape_text(host.phone, -1), subtitle_selectable: true, css_classes: ['property'] })
      link.add_suffix(copy)
      const first = new Adw.ExpanderRow({ title: _('First time with this phone'), subtitle: _('Once: the phone has to trust this PC') })
      for (const step of [
        _('1. Point the camera at the code below and allow the download of the certificate'),
        code(host.ca),
        _('2. iPhone: Settings → General → VPN and Device Management → install the profile; then Settings → General → About → Certificate Trust Settings → switch on “VR Workspace local CA”'),
        _('2. Android: Settings → Security → Encryption and credentials → Install a certificate → CA certificate → the downloaded file (the names differ by maker: search the settings for “certificate”)'),
        _('3. Open the link from the code at the top: iPhone in Safari, Android in Chrome. Then Share → Add to Home Screen (Chrome: ⋮ → Add to Home screen) and start it from there: on an iPhone only then it is fullscreen'),
        _('4. Switch off the rotation lock, hold the phone in landscape, tap the screen once and put it in the headset'),
        _('A Samsung phone in a Gear VR starts the Oculus app when put in: switch that off once (see docs/MANUAL.md, “Android phone”)'),
      ]) first.add_row(typeof step === 'string' ? new Adw.ActionRow({ title: step }) : step)
      // Two ways to connect, a tab and a code each: on the Wi-Fi at home, and from anywhere over the internet. (At home
      // the second does not work: the router does not take the PC's own address on the internet from inside.) The tabs
      // The codes for home only while VR Workspace is on, as before.
      const ways = tabbed(connect, _('Local Wi-Fi'), _('Remote'))
      ways.add(0, group(connect, {
        description: _('Point the phone camera at the code and open the link: on an iPhone in Safari (Chrome there reaches this PC only with the permission for the local network), on Android in Chrome. The phone and this PC must be on the same Wi-Fi.'),
      }, code(host.phone)), () => running)
      ways.add(0, group(connect, {}, link, first), () => running)
      // From outside the home (the mobile internet, another Wi-Fi): this PC's address on the internet, and a second
      // code with it. The server takes a new address when it starts (certificate, key, video), so it says when.
      const address = new Adw.EntryRow({ title: _('Address of this PC on the internet'), show_apply_button: true })
      address.connect('apply', () => {
        const text = address.text.trim()
        if (!text || (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(text) && text.length <= 50)) change('publicHost', text) // the same check as the server's
        else window.add_toast(new Adw.Toast({ title: _('Not an address: an IP address such as 203.0.113.5, or a name') }))
      })
      const outsideCode = new Adw.Bin()
      const outside = ways.add(1, group(connect, {}, address, outsideCode))
      showWays = ways.show
      let addressShown, outsideShown
      shows.publicHost = value => { if (value !== addressShown) address.text = addressShown = value }
      shows.outside = url => {
        if (url !== outsideShown) outsideCode.child = (outsideShown = url) ? code(url) : null
        const wanted = last.publicHost, using = url.split('/')[2]?.split(':')[0]
        outside.description = !wanted ? _('For the mobile internet or another Wi-Fi this PC needs an address on the internet that does not change (a static IP from the provider). Enter it here.')
          : last.settingsOnly ? _('Switch VR Workspace on: the code for outside the home appears here.')
            : using !== wanted.toLowerCase() ? _('Switch VR Workspace off and on to use this address.')
              : _('In the router, pass the ports 8443 (TCP) and 8189 (UDP and TCP) on to this PC. Away from home (Wi-Fi off), open the link from this code in Safari and add it to the Home Screen: a second icon, for outside the home. At home use the one from Local Wi-Fi.')
      }
      const pc = group(connect, { title: _('On This PC') },
        new Adw.ActionRow({
          title: _('Sound'),
          subtitle: _('While the phone is connected, the sound of this PC plays on the phone (output “VR-Headset”). The volume and mute keys of the PC work as usual'),
        }),
        toggle('phoneMic', _('Phone microphone'), _('While the phone is connected, it is the microphone of this PC (input “VR-Headset”, used by default meanwhile). The phone asks for permission when the page starts')),
        action(_('See what the headset shows'), _('One flat picture in the browser that follows the head; record it with any screen recorder'), _('Open'),
          () => Gtk.show_uri(window, 'http://localhost:8080/?spectator', Gdk.CURRENT_TIME)))

      // ---- Monitors: a map to arrange them on, what applies to all, then one tab for each
      const monitors = new Adw.PreferencesPage({ title: _('Monitors'), icon_name: 'video-display-symbolic' })
      const monitorKeys = () => Object.keys(shows).filter(key => /^m\d+\./.test(key))
      const tabs = new Gtk.Stack({ vhomogeneous: false })

      // The map is the sphere unrolled and seen from inside: straight ahead in the middle, behind you at both edges,
      // the horizon across. A monitor is as big on it as it looks. Dragging one moves it in the sphere; the headset
      // and GNOME follow when it is let go (GNOME rearranging its monitors at every step of the way would blink).
      const map = new Gtk.DrawingArea({ content_height: 230, hexpand: true, css_classes: ['card'] })
      let held = null, moved = null // the monitor under the pressed pointer; where it has been dragged to
      const boxes = () => last.monitors.map((monitor, i) => {
        const { id, name } = monitor
        const [w, h] = monitor.crop ? monitor.crop.slice(2) : (monitor.virtual ? last[`${id}.size`] : '16x9').split('x') // crop: a single window // shortcut: a real monitor is drawn 16:9, the server does not tell its size
        const wide = Math.min(170, last[`${id}.span`] * 1.5 / last[`${id}.dist`]) // nearer than 1.5 m it looks wider
        const at = moved?.id === id ? moved : { yaw: last[`${id}.yaw`], pitch: last[`${id}.pitch`] }
        return { id, i, name, hidden: last[`${id}.hidden`], yaw: at.yaw, pitch: at.pitch, wide, tall: wide * h / w }
      })
      map.set_draw_func((_area, cr, width, height) => {
        const scale = width / 360, ink = map.get_color()
        const [themed, accent] = map.get_style_context().lookup_color('accent_bg_color')
        const paint = (colour, alpha) => cr.setSourceRGBA(colour.red, colour.green, colour.blue, alpha)
        cr.setLineWidth(1)
        paint(ink, 0.15) // the horizon and straight ahead
        cr.moveTo(0, Math.round(height / 2) + 0.5)
        cr.lineTo(width, Math.round(height / 2) + 0.5)
        cr.moveTo(Math.round(width / 2) + 0.5, 0)
        cr.lineTo(Math.round(width / 2) + 0.5, height)
        cr.stroke()
        for (const box of boxes()) {
          const current = tabs.visible_child_name === box.id, colour = current && themed ? accent : ink
          const w = box.wide * scale, h = box.tall * scale, y = height / 2 - box.pitch * scale - h / 2
          const label = map.create_pango_layout(`${box.i + 1}`)
          const [labelWidth, labelHeight] = label.get_pixel_size()
          for (const turn of [-360, 0, 360]) { // a monitor behind you shows at both edges
            const x = (box.yaw + turn + 180) * scale - w / 2
            if (x > width || x + w < 0) continue
            cr.rectangle(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(w), Math.round(h))
            paint(colour, box.hidden ? 0.06 : current ? 0.4 : 0.16)
            cr.fillPreserve()
            paint(colour, box.hidden ? 0.3 : 0.85)
            cr.setLineWidth(current ? 2 : 1)
            cr.stroke()
            paint(ink, box.hidden ? 0.4 : 1)
            cr.moveTo(x + (w - labelWidth) / 2, y + (h - labelHeight) / 2)
            PangoCairo.show_layout(cr, label)
          }
        }
        cr.$dispose()
      })
      redraw = () => map.queue_draw()
      tabs.connect('notify::visible-child-name', redraw)
      const drag = new Gtk.GestureDrag()
      drag.connect('drag-begin', (_drag, x, y) => {
        const scale = map.get_width() / 360, middle = map.get_height() / 2
        held = boxes().reverse().find(box => Math.abs(y - (middle - box.pitch * scale)) <= box.tall * scale / 2 &&
          [-360, 0, 360].some(turn => Math.abs(x - (box.yaw + turn + 180) * scale) <= box.wide * scale / 2)) ?? null
        if (!held) return
        drag.set_state(Gtk.EventSequenceState.CLAIMED)
        tabs.visible_child_name = held.id // a click on a monitor opens its tab
      })
      drag.connect('drag-update', (_drag, dx, dy) => {
        if (!held) return
        const scale = map.get_width() / 360, [, lowest, highest] = host.monitor.pitch
        moved = {
          id: held.id,
          yaw: ((Math.round(held.yaw + dx / scale) + 540) % 360) - 180,
          pitch: Math.max(lowest, Math.min(highest, Math.round(held.pitch - dy / scale))),
        }
        redraw()
      })
      drag.connect('drag-end', () => {
        for (const key of moved ? ['yaw', 'pitch'] : []) {
          const name = `${moved.id}.${key}`, value = moved[key]
          last[name] = value
          change(name, value)
          fromServer(() => shows[name]?.(value))
        }
        held = moved = null
        redraw()
      })
      map.add_controller(drag)
      group(monitors, {
        title: _('Arrangement'),
        description: _('The view around you, unrolled: straight ahead is the middle, behind you are the edges, the line across is the horizon. Drag a monitor to where you want to see it. GNOME puts its monitors the same way, so the pointer crosses from one to another where you see them side by side.'),
      }, map)
      group(monitors, {},
        action(_('Centre on gaze'), _('Look where the middle of the map should be, then press'), _('Centre'),
          () => talk(session, '/params', { recenter: Date.now() }), 'suggested-action'),
        new Adw.ActionRow({
          title: _('Arrange in the headset: Num Lock'),
          subtitle: _('While Num Lock is on (F12 on a keyboard connected to the phone), the mouse works in the headset. Look at a monitor, hold the left button and carry it with your gaze. Wheel: size. Shift+wheel: curve. Ctrl+wheel: distance. Keys 1–4: hide or show a monitor, 5: centre. Num Lock again gives the mouse back; the rest of the keyboard works as usual.'),
        }),
        toggle('hideMonitors', _('Hide all monitors'), _('To look at the background, or to work with single windows alone: those stay')),
        number('windowDist', host.layout.windowDist, _('Distance of new windows, m'), _('Farther is smaller. At 1.5 one pixel of a window is one pixel of the screen, the sharpest text; farther it is softer')),
        // 'dist': the distance used to be one for all monitors
        action(_('Reset the arrangement'), _('Every monitor back to its place, size and distance'), _('Reset'),
          () => talk(session, '/params', Object.fromEntries([...monitorKeys().filter(key => !key.endsWith('.size')), 'dist'].map(key => [key, null]))), 'destructive-action')) // not the pixel sizes: that would restart the picture
      const counts = Array.from({ length: settings.maxVirtual + 1 }, (_n, i) => String(i))
      const count = new Adw.ComboRow({ title: _('Number'), model: Gtk.StringList.new(counts) })
      count.connect('notify::selected', () => change('virtual', count.selected))
      group(monitors, {
        title: _('Virtual Monitors'),
        description: _('Extra monitors that exist only in the headset; windows and the pointer go there as to any monitor. Each has its size on its tab below. A change restarts the picture, it is back in about 10 s.'),
      }, count)
      // One tab for each monitor; a click on the map opens the tab of that monitor.
      group(monitors, { title: _('Each Monitor') }, new Gtk.StackSwitcher({ stack: tabs, halign: Gtk.Align.CENTER, margin_bottom: 12 }), tabs)
      let shown // the monitors the page has tabs for
      shows.monitors = list => {
        if (JSON.stringify(list) === shown) return
        shown = JSON.stringify(list)
        const open = tabs.visible_child_name
        for (let tab; (tab = tabs.get_first_child());) tabs.remove(tab)
        for (const key of monitorKeys()) delete shows[key]
        list.forEach(({ id, name, virtual, window: single }, i) => {
          const tab = new Adw.PreferencesGroup()
          const size = virtual
            ? new Adw.ComboRow({ title: _('Size, pixels'), subtitle: _('A change restarts the picture'), model: Gtk.StringList.new(settings.virtualSizes.map(s => s.replace('x', ' × '))) })
            : new Adw.ActionRow({ title: _('Size, pixels'), subtitle: single ? _('This is a single window: it is as big as that window is on the desktop') : _('This is a real monitor: its size is set in GNOME Settings → Displays') })
          if (virtual) {
            size.connect('notify::selected', () => change(`${id}.size`, settings.virtualSizes[size.selected]))
            shows[`${id}.size`] = value => size.selected = settings.virtualSizes.indexOf(value)
          }
          for (const row of [
            size,
            number(`${id}.yaw`, host.monitor.yaw, _('Right / left, °')),
            number(`${id}.pitch`, host.monitor.pitch, _('Up / down, °')),
            number(`${id}.span`, host.monitor.span, _('Width, °'), _('What it takes up at 1.5 m; closer it looks bigger, as a real one does')),
            number(`${id}.curve`, host.monitor.curve, _('Curve, %'), _('100 wraps it around you, 0 makes it flat')),
            number(`${id}.dist`, host.monitor.dist, _('Distance, m')),
            toggle(`${id}.hidden`, _('Hidden'), `${_('While arranging in the headset: key')} ${i + 1}`),
          ]) tab.add(row)
          tabs.add_titled(tab, id, `${i + 1} · ${name}`)
        })
        if (list.some(({ id }) => id === open)) tabs.visible_child_name = open
        count.selected = list.filter(m => m.virtual).length
      }

      // ---- Background: a gallery with a tab for photos and one for videos, then what applies to both.
      // Each tab is a book of pages with 3 x 3 pictures, leafed through sideways (wheel, drag or the arrows).
      const background = new Adw.PreferencesPage({ title: _('Background'), icon_name: 'preferences-desktop-wallpaper-symbolic' })
      const book = () => {
        const carousel = new Adw.Carousel({ spacing: 12 })
        const leaf = by => carousel.n_pages && carousel.scroll_to(carousel.get_nth_page(Math.max(0, Math.min(carousel.n_pages - 1, Math.round(carousel.position) + by))), true)
        const bar = new Gtk.Box({ halign: Gtk.Align.CENTER, spacing: 6 })
        for (const [icon, by, tip] of [['go-previous-symbolic', -1, _('Previous page')], [null], ['go-next-symbolic', 1, _('Next page')]]) {
          if (!icon) { bar.append(new Adw.CarouselIndicatorDots({ carousel })); continue }
          const arrow = new Gtk.Button({ icon_name: icon, tooltip_text: tip, css_classes: ['flat', 'circular'] })
          arrow.connect('clicked', () => leaf(by))
          bar.append(arrow)
        }
        const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6 })
        box.append(carousel)
        box.append(bar)
        return { carousel, box, bar }
      }
      const photos = book(), videos = book()
      const stack = new Gtk.Stack({ vhomogeneous: false })
      stack.add_titled(photos.box, 'photos', _('Photos'))
      stack.add_titled(videos.box, 'videos', _('Videos'))
      group(background, {}, new Gtk.StackSwitcher({ stack, halign: Gtk.Align.CENTER, margin_bottom: 12 }), stack)
      let cards = [], listed // { file, button } of every picture in the gallery; the list they were made from
      shows.bg = file => {
        for (const { file: its, button } of cards) its === file ? button.add_css_class('vr-current') : button.remove_css_class('vr-current')
      }
      const remove = (file, title) => {
        const name = file.replace(/^bg\//, '')
        try { // to the trash, not away: a mistaken click can be undone in Files
          Gio.File.new_for_path(GLib.build_filenamev([host.bgDir, name])).trash(null)
        } catch (e) {
          return window.add_toast(new Adw.Toast({ title: e.message }))
        }
        try { Gio.File.new_for_path(GLib.build_filenamev([host.bgDir, '.thumbs', `${name}.jpg`])).delete(null) } catch {} // its preview
        if (last.bg === file) change('bg', last.bg = 'black') // the headset must not be left with a missing picture
        window.add_toast(new Adw.Toast({ title: `${_('Moved to the trash')}: ${title}` }))
        gallery()
      }
      const card = (file, title, picture, video) => {
        // The Clamp gives the preview its size: a picture alone asks for the size of its file.
        const thumb = new Gtk.Overlay({ child: new Adw.Bin({ child: picture && new Adw.Clamp({ maximum_size: 170, child: picture }), height_request: 84, overflow: Gtk.Overflow.HIDDEN, css_classes: ['vr-thumb'] }) })
        if (video) thumb.add_overlay(new Gtk.Image({ icon_name: 'media-playback-start-symbolic', halign: Gtk.Align.END, valign: Gtk.Align.END, margin_end: 6, margin_bottom: 6, css_classes: ['osd', 'circular'] }))
        const face = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 6 })
        face.append(thumb)
        face.append(new Gtk.Label({ label: title, ellipsize: Pango.EllipsizeMode.END, css_classes: ['caption'] }))
        const button = new Gtk.Button({ child: face, tooltip_text: title, css_classes: ['flat', 'vr-card'] })
        button.connect('clicked', () => {
          change('bg', file)
          shows.bg(file) // marked at once, as any other control shows what was just chosen
        })
        cards.push({ file, button })
        const cell = new Gtk.Overlay({ child: button, css_classes: ['vr-cell'] })
        if (file !== 'black') { // shown when the pointer is over the picture
          const bin = new Gtk.Button({ icon_name: 'user-trash-symbolic', tooltip_text: _('Move to the trash'), halign: Gtk.Align.END, valign: Gtk.Align.START, margin_top: 10, margin_end: 10, css_classes: ['osd', 'circular', 'vr-delete'] })
          bin.connect('clicked', () => remove(file, title))
          cell.add_overlay(bin)
        }
        return cell
      }
      const fill = ({ carousel, bar }, cells) => {
        const at = Math.round(carousel.position)
        while (carousel.n_pages) carousel.remove(carousel.get_nth_page(0))
        for (let first = 0; first < Math.max(cells.length, 1); first += 9) {
          const page = new Gtk.Grid({ column_homogeneous: true, column_spacing: 6, row_spacing: 6, hexpand: true, valign: Gtk.Align.START })
          // empty places too, so that a page with one picture still has three columns
          for (let i = 0; i < 9; i++) if (cells[first + i] || i < 3) page.attach(cells[first + i] ?? new Adw.Bin(), i % 3, Math.floor(i / 3), 1, 1)
          carousel.append(page)
        }
        bar.visible = carousel.n_pages > 1
        return at
      }
      const turnTo = ({ carousel }, page) => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => { // once the pages have their places
        if (carousel.n_pages) carousel.scroll_to(carousel.get_nth_page(Math.min(page, carousel.n_pages - 1)), false)
        return GLib.SOURCE_REMOVE
      })
      const gallery = async () => {
        const files = await talk(session, '/bgs')
        if (!files || JSON.stringify(files) === listed) return
        const first = !listed
        listed = JSON.stringify(files)
        cards = []
        const cells = { photos: [card('black', _('Black'), null)], videos: [] }
        for (const file of files) {
          const name = file.replace(/^bg\//, ''), video = VIDEO.test(name)
          const picture = new Gtk.Picture({ content_fit: Gtk.ContentFit.COVER, can_shrink: true })
          cells[video ? 'videos' : 'photos'].push(card(file, name.replace(/\.\w+$/, '').replaceAll('_', ' '), picture, video))
          load(session, '/thumb/' + encodeURIComponent(name)).then(bytes => {
            try { picture.paintable = Gdk.Texture.new_from_bytes(bytes) } catch {} // no preview: the card stays black
          })
        }
        const were = { photos: fill(photos, cells.photos), videos: fill(videos, cells.videos) }
        fromServer(() => shows.bg(last.bg))
        if (first) { // open at the picture in use
          const tab = VIDEO.test(last.bg) ? 'videos' : 'photos'
          stack.visible_child_name = tab
          were[tab] = Math.floor(Math.max(0, cells[tab].findIndex(cell => cell.child === cards.find(c => c.file === last.bg)?.button)) / 9)
        }
        turnTo(photos, were.photos)
        turnTo(videos, were.videos)
      }
      // Made when the page is first opened (its pages can be turned only once they are on the screen), and looked
      // over every time it is opened again: files may have been added.
      background.connect('map', gallery)
      group(background, {},
        number('bgYaw', host.layout.bgYaw, _('Rotation, °'), _('Turns the scene around you')),
        number('bgDim', host.layout.bgDim, _('Darkening, %'), _('So that the panels stand out. Also in the headset: arranging mode, look down')),
        number('bgBlur', host.layout.bgBlur, _('Blur, %'), _('So that the scene does not draw the eye')),
        toggle('autoBlack', _('Black while a window is fullscreen'), _('For films: the scene goes dark around them')),
        action(_('Your own backgrounds'), _('Put 360° photos or videos (equirectangular, twice as wide as tall; .jpg, .png, .mp4, .webm, .mov) into the folder'), _('Open Folder'),
          () => Gio.AppInfo.launch_default_for_uri(GLib.filename_to_uri(host.bgDir, null), null)))

      // ---- Headset: the phone's camera and the lenses
      const headset = new Adw.PreferencesPage({ title: _('Headset'), icon_name: 'camera-photo-symbolic' })
      // Three tabs: the phone's lenses, the phone's camera, and what every headset shows alike. (The picture of a
      // headset on a cable is switched on in the top bar menu.)
      const kinds = tabbed(headset, _('Lens Calibration'), _('Phone Camera'), _('Picture'))
      const camera = new Adw.ActionRow({ title: _('Camera the phone gave'), css_classes: ['property'], visible: false })
      shows.camLabel = label => Object.assign(camera, { subtitle: GLib.markup_escape_text(label, -1), visible: true })
      kinds.add(0, group(headset, {
        description: _('First the two distances, until both pictures merge without eye strain. Then k1 and k2, until straight lines are straight at the edges. Then the colour fringes, until white text near the edge has no red and blue outlines. The background “test grid” shows all of it best.'),
      },
      number('lensDist', host.lens.lensDist, _('Screen to lens, mm')),
      number('ipd', host.lens.ipd, _('Lens separation, mm')),
      number('k1', host.lens.k1, _('Lens distortion k1')),
      number('k2', host.lens.k2, _('Lens distortion k2')),
      number('chroma', host.lens.chroma, _('Colour fringes, %')),
      number('screenW', host.lens.screenW, _('Phone screen width, mm')),
      number('cx', host.lens.cx, _('Centre shift, horizontal, mm')),
      number('cy', host.lens.cy, _('Centre shift, vertical, mm')),
      action(_('Reset the calibration'), _('Back to the values found for an iPhone 15 Pro in a Gear VR'), _('Reset'),
        () => talk(session, '/params', Object.fromEntries(Object.keys(host.lens).map(key => [key, null]))), 'destructive-action')))
      kinds.add(1, group(headset, {
        description: _('See the room through the camera of the phone. It is open only while its picture is needed.'),
      },
      toggle('passthrough', _('Camera as the background'), _('Pass-through: the room instead of the scene, the monitors stay')),
      number('camBelow', host.layout.camBelow, _('Camera when looking down, °'), _('To see the keyboard and your hands: the camera shows below this angle under the horizon. 0 switches it off')),
      toggle('camKeep', _('Keep the camera open'), _('The phone then asks for permission once, at the start, and not at every look down; its camera sign stays on. For a page started from the iPhone home screen, which does not remember the permission')),
      number('camFov', host.layout.camFov, _('Camera view angle, °'), _('Set it so that things look their real size')),
      toggle('sixDof', _('Head movement from the camera'), _('Lean toward a window to read it, lean back, a little aside: the phone finds where the head is in the room from what its camera sees. The room is looked around first, for 15 seconds: when this is switched on, or with the 6D button over the list of applications in the headset. The camera stays open. Not while arranging')),
      number('leanGain', host.layout.leanGain, _('Strength of the lean, ×'), _('1: a window comes nearer as a real monitor an arm away would. More: a smaller lean does as much. Also among the settings in the headset')),
      number('roomDepth', host.layout.roomDepth, _('Distance to what the camera sees, m'), _('For the head movement: how far the things around usually are. Larger makes the same lean move the windows more')),
      number('trackFov', host.layout.trackFov, _('What the camera really sees across, °'), _('For the head movement. 72 for the main camera of an iPhone; the angle above is only for how its picture is shown')),
      number('camShiftX', host.layout.camShiftX, _('Shift the picture right / left, °')),
      number('camShiftY', host.layout.camShiftY, _('Shift the picture up / down, °')),
      camera))
      kinds.add(2, group(headset, {
        title: _('Picture'),
      },
      number('sharpen', host.layout.sharpen, _('Text sharpness, %'), _('Crisper letters through the lenses; too much draws bright edges around them')),
      number('glassesFov', host.lens.glassesFov, _('Field of view on a cable, °'), _('Of a headset on a cable, across the diagonal, as the maker gives it. On a monitor standing in for one, 90 shows more'))))
      kinds.add(2, group(headset, {
        title: _('Highlights'),
        description: _('A soft light around panels: the one in the arranging mode under the pointer, being carried or resized, and the window that gets the keyboard.'),
      },
      colour('glowColor', _('Colour'), _('It drifts a little around the panel')),
      toggle('focusGlow', _('Light the window that gets the keyboard'), _('What you type on the PC goes there'))))

      // ---- Helper: Claude in the sphere. How it speaks, and its keys. What a row means is told by its tooltip, not
      // by a line under it.
      const helper = new Adw.PreferencesPage({ title: _('Helper'), icon_name: 'audio-input-microphone-symbolic' })
      const tip = (row, text) => Object.assign(row, { tooltip_text: text })
      const langs = Object.keys(host.langs), language = new Adw.ComboRow({ title: _('Language'), model: Gtk.StringList.new(Object.values(host.langs)) })
      const voice = new Adw.ComboRow({ title: _('Voice') })
      let voices = [] // piper's names of the voices on offer, in the order of the list: those of the language in force
      const showVoice = () => { // from the server: the language, its voices (↓: not on this PC yet, … being downloaded), the one chosen
        const lang = host.voices[last.lang] ? last.lang : 'en', here = last.voicesHere ?? [], file = name => name.split('#')[0]
        const labels = host.voices[lang].map(([name, label]) => label + (last.voiceGetting === file(name) ? ' …' : here.includes(file(name)) ? '' : ' ↓'))
        if (labels.join() !== voices.shown) voice.model = Gtk.StringList.new(labels)
        voices = Object.assign(host.voices[lang].map(([name]) => name), { shown: labels.join() })
        voice.selected = Math.max(0, voices.indexOf(last.assistVoice))
        language.selected = langs.indexOf(lang)
      }
      for (const key of ['lang', 'assistVoice', 'voicesHere', 'voiceGetting']) shows[key] = showVoice
      language.connect('notify::selected', () => change('lang', langs[language.selected]))
      voice.connect('notify::selected', () => voices[voice.selected] && change('assistVoice', voices[voice.selected]))
      group(helper, { title: _('Voice') },
        tip(language, _('The language of everything written in the sphere. You speak with the helper in it, and it answers in it.')),
        tip(voice, _('The voice of its answers in a live talk. One marked ↓ is not on this PC yet: it is downloaded when chosen, 60 to 80 MB. A sample is spoken after every change.')),
        tip(number('assistPitch', host.layout.assistPitch, _('Timbre, %')), _('Under 100: a deeper voice. Over 100: a lighter one.')),
        tip(number('assistSpeed', host.layout.assistSpeed, _('Speed of speech, %')), _('How fast the helper speaks.')),
        tip(number('talkSleep', host.layout.talkSleep, _('Falls asleep after silence, s')), _('A live talk switches itself off when nobody has said anything for this long.')),
        tip(action(_('Sample of the voice'), '', _('Listen'), () => talk(session, '/assist/voice', {})),
          _('A short phrase in the voice as it is set now. It sounds where the sound of this PC goes: in the headset while a phone is connected.')))
      // A key, as its cap, or for the mouse plain words; what it does; and more of it, as the tooltip
      const key = (cap, words, does, more) => {
        const row = new Adw.ActionRow({ title: does })
        row.add_suffix(new Gtk.Label({ label: cap || words, valign: Gtk.Align.CENTER, css_classes: [cap ? 'vr-key' : 'dim-label'] }))
        return tip(row, more)
      }
      group(helper, { title: _('Keys') },
        key('Insert', '', _('Live talk on and off'), _('No key held: you speak, the helper answers by voice. Fn+0 on a small keyboard. Shift+Insert and Ctrl+Insert stay the programs\'. Only while the headset is in use.')),
        key('Caps Lock', '', _('Mode with marks'), _('First press: speak, and mark with the mouse what the helper is to look at. Second press: send. While the helper works: stop it. When it asks: yes. Only while the headset is in use.')),
        key('Esc', '', _('Give the mode up'), _('In the mode with marks: leave it, and the marks are wiped.')),
        key('', _('click'), _('Mark a whole window'), _('In the mode with marks: the helper will see all of this window.')),
        key('', _('left button, drag'), _('Mark a part of a window'), _('In the mode with marks: a frame around what the helper is to look at.')),
        key('', _('right button, drag'), _('Point with an arrow'), _('In the mode with marks: from the arrow\'s tail to what it points at.')))

      pages = [monitors, background, headset, helper]
      for (const page of pages) window.add(page)
      pages.push(pc)
    }

    let last, seen, busy = false, asked = 0 // the settings as last answered; the same as text; an answer is awaited; when the settings-only server was last asked for
    const tick = async () => {
      if (busy) return
      busy = true
      try {
        const settings = await talk(session, '/params?full')
        const on = !!settings && !settings.settingsOnly
        showPower(on ? settings : null)
        // VR Workspace is off: the settings come from the same server started without the stream. Asked for again
        // every few seconds until it answers; not while the switch is being followed, starting it would stop that.
        if (!settings && !wanted && Date.now() - asked > 3000) {
          asked = Date.now()
          try { settingsOnly(true) } catch {} // no systemctl: the window then has only the switch
        }
        if (settings && !pages) {
          host = await talk(session, '/host')
          if (host) build(last = settings)
        }
        // The settings work whenever a server answers; the phone's links are of use only while VR Workspace is on.
        for (const part of pages ?? []) part instanceof Adw.PreferencesPage ? part.sensitive = !!settings : part.visible = on
        running = on
        showWays()
        if (!settings || !pages || JSON.stringify(settings) === seen) return
        last = settings
        seen = JSON.stringify(settings)
        fromServer(() => {
          shows.monitors(settings.monitors) // first: it makes the rows of the monitors, which then get their values
          for (const [key, show] of Object.entries(shows)) if (settings[key] !== undefined && !(Date.now() - touched[key] < 1000)) show(settings[key])
        })
        redraw()
      } finally {
        busy = false
      }
    }
    tick()
    const timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => (tick(), GLib.SOURCE_CONTINUE))
    window.connect('close-request', () => {
      GLib.source_remove(timer)
      session.abort()
      try { settingsOnly(false) } catch {} // if it was ours; VR Workspace itself is not touched
      return false
    })
    window.set_default_size(820, 860) // wide enough for the five tabs to stay in the title bar
    window.search_enabled = true
  }
}
