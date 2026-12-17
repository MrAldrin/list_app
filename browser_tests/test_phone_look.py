"""Phone look: screenshots of the main phone flow in WebKit, for an agent to view.

The checks here only prove that the flow runs. The value is the screenshots in
`.phone-look/`: before an agent reports UI work as done, it opens them and
looks for blur, hidden bars, overlaps and gaps. See docs/browser-testing.md.
"""

from pathlib import Path

import pytest
from playwright.sync_api import Page, expect
from svelte_app import (
    PHONE,
    add_item,
    create_list,
    dismiss_toasts,
    room_app_url,
    sign_in,
)

OUT = Path(__file__).resolve().parent.parent / ".phone-look"
# iPhone 15 size and pixel density, so text and edges look as on the phone.
IPHONE = {**PHONE, "device_scale_factor": 3, "is_mobile": True}


def shot(page: Page, name: str) -> None:
    page.wait_for_timeout(300)  # let transitions settle before the picture
    page.screenshot(path=OUT / f"{name}.png")


@pytest.mark.phone_look
def test_phone_look(svelte_server, open_session):
    OUT.mkdir(exist_ok=True)
    for old in OUT.glob("*.png"):
        old.unlink()
    page = open_session("phone", **IPHONE)

    page.goto(room_app_url(svelte_server))
    expect(page.get_by_label("Room Password")).to_be_visible()
    shot(page, "01-sign-in")

    sign_in(page, svelte_server)
    shot(page, "02-room")

    create_list(page, "Groceries")
    for name in ["milk", "bread", "eggs", "coffee", "apples", "butter"]:
        add_item(page, name)
    dismiss_toasts(page)
    shot(page, "03-list")

    # Many rows: the top bar must stay sharp and visible after scrolling.
    for n in range(1, 25):
        add_item(page, f"item {n}")
    dismiss_toasts(page)
    page.get_by_text("item 24").scroll_into_view_if_needed()
    shot(page, "04-list-scrolled")

    field = page.get_by_label("Add or Search")
    field.click()
    field.fill("mi")
    shot(page, "05-search-typing")
    field.fill("")

    page.goto(room_app_url(svelte_server))
    page.get_by_role("button", name="Room menu").click()
    shot(page, "06-room-menu")
