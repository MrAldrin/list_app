"""The bottom bar: "Add or Search" on the list page and "Add New List" on the
room page sit at the bottom of a phone screen, within thumb reach.
"""

import re

import pytest
from playwright.sync_api import Locator, Page, expect
from svelte_app import (
    PHONE,
    add_item,
    api_seed,
    api_sign_in,
    create_list,
    open_list,
    sign_in,
)


def box_of(locator) -> dict:
    box = locator.bounding_box()
    assert box
    return box


def assert_at_bottom(page: Page, locator) -> None:
    viewport = page.viewport_size
    assert viewport
    box = box_of(locator)
    # Inside the screen and in its lowest part.
    assert box["y"] + box["height"] <= viewport["height"], (box, viewport)
    assert box["y"] > viewport["height"] - 120, (box, viewport)


@pytest.mark.all_engines
def test_add_controls_sit_at_the_bottom_and_suggestions_open_upwards(
    svelte_server, open_session
):
    page = open_session("phone", **PHONE)
    sign_in(page, svelte_server)
    expect(page.locator('meta[name="viewport"]')).to_have_attribute(
        "content", re.compile(r"\bviewport-fit=cover\b")
    )
    # These engines have no physical cutout. The bar still needs a bottom gap.
    expect(page.locator(".bottom-bar")).to_have_css("padding-bottom", "12px")
    assert_at_bottom(page, page.get_by_role("button", name="Add New List"))

    create_list(page, "Groceries")
    field = page.get_by_role("combobox", name="Add or Search")
    assert_at_bottom(page, field)

    # Enough rows to scroll: the last one can still scroll out from under the bar.
    for index in range(20):
        add_item(page, f"item {index:02d}")
    last = page.get_by_role("button", name="item 19", exact=True)
    last.scroll_into_view_if_needed()
    page.mouse.wheel(0, 5000)
    page.wait_for_timeout(200)
    assert (
        box_of(last)["y"] + box_of(last)["height"]
        <= box_of(page.locator(".bottom-bar"))["y"] + 1
    )
    assert_at_bottom(page, field)

    # Suggestions open above the field, not below it off the screen.
    field.fill("item 1")
    suggestions = page.get_by_role("listbox", name="Suggestions")
    expect(suggestions).to_be_visible()
    assert (
        box_of(suggestions)["y"] + box_of(suggestions)["height"] <= box_of(field)["y"]
    )


def test_controls_clear_simulated_screen_cutouts(svelte_server, open_session) -> None:
    width, height = 480, 320
    top, right, bottom, left = 24, 88, 34, 112
    page = open_session("cutout", viewport={"width": width, "height": height})
    # Chromium lets us supply env(safe-area-inset-*) values without a phone.
    # Use different values on each side and leave a narrow area for menus.
    cdp = page.context.new_cdp_session(page)
    cdp.send(
        "Emulation.setSafeAreaInsetsOverride",
        {"insets": {"top": top, "right": right, "bottom": bottom, "left": left}},
    )

    def assert_clear(locator: Locator, bottom_gap: int = bottom) -> None:
        expect(locator).to_be_visible()
        box = box_of(locator)
        assert box["x"] >= left, box
        assert box["x"] + box["width"] <= width - right, box
        assert box["y"] >= top, box
        assert box["y"] + box["height"] <= height - bottom_gap, box

    # The compact bar floats its controls 16px into the home-bar inset: just
    # above the home bar itself, still clear of the side insets.
    compact_gap = bottom - 16

    sign_in(page, svelte_server)
    switcher = page.get_by_role("button", name=re.compile(r"^Switch room"))
    switcher.click()
    expect(switcher).to_have_attribute("aria-expanded", "true")
    menu = page.locator("[popover]:popover-open")
    assert_clear(menu)
    page.keyboard.press("Escape")

    room_menu = page.get_by_role("button", name="Room menu")
    room_menu.click()
    expect(room_menu).to_have_attribute("aria-expanded", "true")
    assert_clear(menu)
    logout = menu.get_by_role("button", name="Log out")
    logout.scroll_into_view_if_needed()
    expect(logout).to_be_in_viewport(ratio=1)
    assert_clear(logout)
    page.keyboard.press("Escape")

    add_list = page.get_by_role("button", name="Add New List")
    assert_clear(add_list, compact_gap)
    add_list.click()
    assert_clear(page.get_by_role("dialog", name="New List"))
    page.keyboard.press("Escape")

    url = api_seed(
        page, svelte_server, {"Groceries": [f"item {i}" for i in range(20)]}
    )["Groceries"]
    open_list(page, url, "Groceries")
    bar = page.locator(".bottom-bar")
    field = page.get_by_role("combobox", name="Add or Search")
    expect(bar).to_have_css("padding-bottom", f"{compact_gap}px")
    assert_clear(field, compact_gap)
    assert_clear(page.get_by_role("button", name="Add", exact=True), compact_gap)
    # While typing, the full bar keeps the whole inset below its controls.
    field.focus()
    expect(bar).to_have_css("padding-bottom", "34px")
    assert_clear(field)
    assert_clear(page.get_by_role("button", name="Add", exact=True))
    field.blur()
    # The list scrolls, but the opaque header starts at the screen edge
    # and stays there. Only its controls sit below the simulated cutout.
    screen = page.locator(".screen")
    header = page.locator("header.bar")
    title = header.get_by_role("heading", name="Groceries")
    for at_bottom in (False, True, False):
        scroll_top = screen.evaluate(
            "(el, end) => { el.scrollTop = end ? el.scrollHeight : 0; return el.scrollTop; }",
            at_bottom,
        )
        assert (scroll_top > 0) == at_bottom
        assert box_of(header)["y"] == 0
        assert_clear(title)
        expect(header).to_have_css("backdrop-filter", "none")
        # Rows never scroll under the bar: iOS 26 blurs the top edge then.
        header_box = box_of(header)
        assert box_of(screen)["y"] == header_box["y"] + header_box["height"]
    # Nor may the page itself bounce, which also triggers that blur.
    expect(page.locator("html")).to_have_css("overscroll-behavior-y", "none")
    assert box_of(page.locator(".connection"))["y"] >= top
    list_menu = page.get_by_role("button", name="List menu")
    list_menu.click()
    expect(list_menu).to_have_attribute("aria-expanded", "true")
    assert_clear(menu)
    page.keyboard.press("Escape")

    add_item(page, "eggs")
    toast = page.locator(".toast").filter(has_text="Added eggs")
    assert_clear(toast)
    toast.get_by_role("button", name="Dismiss").click()
    expect(toast).to_have_count(0)

    # Deleting the test room returns to a page without a bar. Its toast
    # clears only the screen inset; it must not keep the old bar height.
    page.get_by_role("link", name="Back to room").click()
    # The screen box stays between pages; the room page starts at the top.
    expect(page.get_by_role("button", name="Add New List")).to_be_visible()
    assert screen.evaluate("el => el.scrollTop") == 0
    page.get_by_role("button", name="Room menu").click()
    page.get_by_role("button", name="Delete Room").click()
    page.get_by_label("Enter Room Password to Confirm").fill(svelte_server.password)
    page.get_by_role("dialog").get_by_role("button", name="Delete").click()
    expect(bar).to_have_count(0)
    toast = page.locator(".toast").filter(has_text="Room deleted")
    assert_clear(toast)
    expect(page.locator(".toasts")).to_have_css("bottom", f"{bottom + 8}px")


def test_bottom_bar_ignores_overscroll_but_lifts_for_keyboard(
    svelte_server, open_session
) -> None:
    page = open_session("phone", **PHONE)
    # A desktop browser cannot open the phone keyboard or rubber-band like iOS.
    # Simulate the viewport reports but check the actual bar's CSS position.
    page.add_init_script("""(() => {
        const viewport = Object.assign(new EventTarget(), { offsetTop: 0, covered: 0 });
        Object.defineProperty(viewport, 'height', { get: () => window.innerHeight - viewport.covered });
        Object.defineProperty(window, 'visualViewport', { value: viewport });
    })();""")
    api_sign_in(page, svelte_server)
    open_list(
        page,
        api_seed(page, svelte_server, {"Groceries": ["milk"]})["Groceries"],
        "Groceries",
    )
    bar = page.locator(".bottom-bar")
    expect(bar).to_have_css("bottom", "0px")

    page.evaluate("""() => {
        visualViewport.offsetTop = -357;
        visualViewport.dispatchEvent(new Event('scroll'));
    }""")
    expect(bar).to_have_css("bottom", "0px")

    field = page.get_by_role("combobox", name="Add or Search")
    field.focus()
    page.evaluate("""() => {
        visualViewport.offsetTop = 0;
        visualViewport.covered = 300;
        visualViewport.dispatchEvent(new Event('resize'));
    }""")
    expect(bar).to_have_css("bottom", "300px")
    # The keyboard covers the home bar: no gap below the field.
    expect(bar).to_have_css("padding-bottom", "0px")
    field.blur()
    expect(bar).to_have_css("bottom", "0px")
    expect(bar).to_have_css("padding-bottom", "12px")


def test_screen_follows_the_visible_area_when_ios_moves_it(
    svelte_server, open_session
) -> None:
    """iOS moves the visible area down when the add field gets focus, often by
    the whole keyboard height. The header and the first rows must stay in view.

    iOS 26 Safari also shrinks window.innerHeight to the visible height while
    the keyboard is open (measured on an iPhone); the page height stays."""
    page = open_session("phone", **PHONE)
    page.add_init_script("""(() => {
        const fullHeight = window.innerHeight;
        const viewport = Object.assign(new EventTarget(), { offsetTop: 0, covered: 0, scale: 1 });
        Object.defineProperty(viewport, 'height', { get: () => fullHeight - viewport.covered });
        Object.defineProperty(window, 'visualViewport', { value: viewport });
        Object.defineProperty(window, 'innerHeight', { get: () => viewport.height });
    })();""")
    api_sign_in(page, svelte_server)
    open_list(
        page,
        api_seed(page, svelte_server, {"Groceries": ["milk"]})["Groceries"],
        "Groceries",
    )
    viewport = page.viewport_size
    assert viewport
    keyboard = 300
    # On a list, the scrolling box starts below the 44px top bar.
    top_bar = 44
    screen = page.locator(".screen")
    expect(screen).to_have_css("top", f"{top_bar}px")
    expect(screen).to_have_css("bottom", "0px")

    field = page.get_by_role("combobox", name="Add or Search")
    field.focus()
    # The whole visible area moved down by the keyboard height.
    page.evaluate(
        """(keyboard) => {
        visualViewport.covered = keyboard;
        visualViewport.offsetTop = keyboard;
        visualViewport.dispatchEvent(new Event('resize'));
    }""",
        keyboard,
    )
    expect(screen).to_have_css("top", f"{keyboard + top_bar}px")
    bar = page.locator(".bottom-bar")
    expect(bar).to_have_css("padding-bottom", "0px")
    visible_top = keyboard
    visible_bottom = viewport["height"]
    header = box_of(page.locator("header.bar"))
    row = box_of(page.get_by_role("button", name="milk", exact=True))
    bar_box = box_of(bar)
    assert visible_top <= header["y"] < visible_top + 60, header
    assert header["y"] + header["height"] <= row["y"], (header, row)
    assert row["y"] + row["height"] <= bar_box["y"], (row, bar_box)
    assert bar_box["y"] + bar_box["height"] <= visible_bottom + 1, bar_box

    # An item added now shows between the header and the bar.
    field.fill("eggs")
    page.get_by_role("button", name="Add", exact=True).click()
    eggs = page.get_by_role("button", name="eggs", exact=True)
    expect(eggs).to_be_visible()
    assert visible_top <= box_of(eggs)["y"], box_of(eggs)
    assert box_of(eggs)["y"] + box_of(eggs)["height"] <= box_of(bar)["y"]

    field.blur()
    expect(screen).to_have_css("top", f"{top_bar}px")
    expect(bar).to_have_css("padding-bottom", "12px")


@pytest.mark.all_engines
def test_bar_is_a_compact_pill_until_the_field_has_focus(
    svelte_server, open_session
) -> None:
    page = open_session("phone", **PHONE)
    api_sign_in(page, svelte_server)
    open_list(
        page,
        api_seed(page, svelte_server, {"Groceries": ["milk"]})["Groceries"],
        "Groceries",
    )
    bar = page.locator(".bottom-bar")
    field = page.get_by_role("combobox", name="Add or Search")
    add = page.get_by_role("button", name="Add", exact=True)
    expect(bar).to_have_class(re.compile(r"\bcompact\b"))
    # The + keeps the full touch size inside the pill.
    assert box_of(add)["width"] >= 44 and box_of(add)["height"] >= 44

    # Desktop engines do not show a phone keyboard. Check the focus request
    # on a real tap, not just the position after a simulated viewport change.
    field.evaluate("""input => {
        const focus = input.focus.bind(input);
        window.focusRequests = [];
        input.focus = options => {
            window.focusRequests.push(options?.preventScroll);
            focus(options);
        };
    }""")
    field.tap()
    expect(field).to_be_focused()
    assert page.evaluate("focusRequests") == [True]
    page.keyboard.type("bread")
    field.blur()
    # Returning to a draft must leave native caret placement alone.
    field.tap()
    expect(field).to_be_focused()
    expect(field).to_have_value("bread")
    assert page.evaluate("focusRequests") == [True]
    field.fill("")
    field.blur()

    # + with a blank field opens the field instead of adding nothing.
    # (Playwright's WebKit sends no click for a tap on a button that keeps
    # the focus, the old Add button included; a mouse click checks the logic.)
    add.click()
    expect(field).to_be_focused()
    assert page.evaluate("focusRequests") == [True, True]
    expect(bar).not_to_have_class(re.compile(r"\bcompact\b"))
    page.keyboard.type("eggs")
    add.click()
    expect(page.get_by_role("button", name="eggs", exact=True)).to_be_visible()
    expect(field).to_be_focused()

    field.blur()
    expect(bar).to_have_class(re.compile(r"\bcompact\b"))


@pytest.mark.all_engines
def test_a_tap_outside_only_closes_the_keyboard(svelte_server, open_session) -> None:
    page = open_session("phone", **PHONE)
    # Simulate the phone keyboard: it opens with the field's focus and closes
    # with its blur, as on iOS.
    page.add_init_script("""(() => {
        const viewport = Object.assign(new EventTarget(), { offsetTop: 0, covered: 0 });
        Object.defineProperty(viewport, 'height', { get: () => window.innerHeight - viewport.covered });
        Object.defineProperty(window, 'visualViewport', { value: viewport });
        const keyboard = (covered) => () => {
            viewport.covered = covered;
            viewport.dispatchEvent(new Event('resize'));
        };
        addEventListener('focusin', keyboard(300));
        addEventListener('focusout', keyboard(0));
    })();""")
    api_sign_in(page, svelte_server)
    open_list(
        page,
        api_seed(page, svelte_server, {"Groceries": ["milk"]})["Groceries"],
        "Groceries",
    )
    field = page.get_by_role("combobox", name="Add or Search")
    milk = page.get_by_role("button", name="milk", exact=True)
    dialog = page.get_by_role("dialog")

    field.tap()
    expect(field).to_be_focused()
    # The tap closes the keyboard; it does not open the item.
    milk.tap()
    expect(field).not_to_be_focused()
    expect(page.locator(".bottom-bar")).to_have_class(re.compile(r"\bcompact\b"))
    page.wait_for_timeout(300)
    expect(dialog).to_have_count(0)
    # With the keyboard closed, the next tap opens the item as usual.
    milk.tap()
    expect(dialog).to_be_visible()
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0)

    # A toast's button works while the keyboard is open.
    field.tap()
    page.keyboard.type("eggs")
    page.keyboard.press("Enter")
    toast = page.locator(".toast").filter(has_text="Added eggs")
    expect(field).to_be_focused()
    toast.get_by_role("button", name="Dismiss").tap()
    expect(toast).to_have_count(0)

    # A mouse click (no on-screen keyboard) acts at once.
    field.focus()
    milk.click()
    expect(dialog).to_be_visible()
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0)

    # Android's back button closes the keyboard but keeps the focus: a tap
    # then acts at once.
    field.tap()
    page.evaluate("""() => {
        visualViewport.covered = 0;
        visualViewport.dispatchEvent(new Event('resize'));
    }""")
    expect(page.locator(":root")).not_to_have_attribute("data-keyboard", "")
    expect(field).to_be_focused()
    milk.tap()
    expect(dialog).to_be_visible()
