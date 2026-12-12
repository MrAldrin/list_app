"""One solid strip covers the top edge of the screen on every page.

iOS 26 blurs the top of the screen unless a solid, full-width, fixed
element covers the top edge. iOS looks for that element only until the first
tap, so it must be the same element on every page.
"""

import pytest
from playwright.sync_api import Page, expect
from svelte_app import PHONE, create_list, sign_in


def strip_box(page: Page) -> dict:
    box = page.locator(".top-edge").bounding_box()
    assert box
    return box


@pytest.mark.all_engines
def test_top_edge_strip_stays_the_same_element_between_pages(
    svelte_server, open_session
) -> None:
    page = open_session("top-edge", **PHONE)
    sign_in(page, svelte_server)
    strip = page.locator(".top-edge")
    expect(strip).to_be_visible()
    box = strip_box(page)
    assert box["y"] == 0 and box["x"] == 0, box
    assert box["width"] == 390 and box["height"] > 10, box
    # Solid, so iOS uses its colour instead of a blur.
    background = strip.evaluate("el => getComputedStyle(el).backgroundColor")
    assert background.startswith("rgb("), background
    # Taps go through to what is below it.
    expect(strip).to_have_css("pointer-events", "none")

    # Moving to a list and back keeps the very same element.
    strip.evaluate("el => { el.dataset.marker = 'first' }")
    create_list(page, "Groceries")
    expect(strip).to_have_attribute("data-marker", "first")
    # The list title bar starts at the top edge too, below the strip.
    header = page.locator("header.list-top-bar")
    assert header.bounding_box()["y"] == 0  # type: ignore[index]
    title = page.get_by_role("heading", name="Groceries").bounding_box()
    assert title and title["y"] >= 0
    page.go_back()
    expect(page.get_by_role("button", name="Add New List")).to_be_visible()
    expect(strip).to_have_attribute("data-marker", "first")
