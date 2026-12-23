"""Fill a test database with sample rooms, lists and items, ready for testing.

Usage:
    DB_PATH=/path/to/test.db uv run python scripts/seed_test_data.py

`serve_svelte_local.py --seed` runs this for you. It gives `Home` (password
APP_PASSWORD) and `Cabin` (password `cabin`) fixed room codes, `home-test` and
`cabin-test`, so a browser that remembers them keeps working with a new test
database. `Cabin` gets lists that exercise most features: dates for the
reminders (relative to today), tags with colors, both tag modes, add counts and
add times for sorting and usual items, checked items, a hide-done setting, a
long list and an empty list.

The room codes are set on every run. The sample data is added only once, while
`Cabin` does not exist; dates are relative to the day it is added, so start a
fresh database (`serve_svelte_local.py --fresh --seed`) on another day.
"""

import json
import os
import subprocess
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import NamedTuple

DATABASE_TOOL = (
    Path(__file__).resolve().parents[1] / "frontend/scripts/test-database.ts"
)

SEED_ROOM = "Cabin"
SEED_ROOM_PASSWORD = "cabin"


class Item(NamedTuple):
    name: str
    quantity: int | None = None
    description: str = ""
    tags: tuple[str, ...] = ()
    checked: bool = False
    # Days from today: negative is overdue, 0 today, None no date.
    due_in_days: int | None = None
    # Times added (shown as "Added 3 times"; usual items need 2 or more).
    add_count: int = 1
    # Last added this many hours ago, for the "Added" sort.
    added_hours_ago: int = 0


class ListSpec(NamedTuple):
    tags: tuple[str, ...]
    items: tuple[Item, ...]
    # (tag name, color index 0-6) pairs.
    colors: tuple[tuple[str, int], ...] = ()
    tag_mode: str = "multi"
    # (mode, age_days, recent_count) for hide-done, or None for the default.
    hide_done: tuple[str, int, int] | None = None


_BIG_SHOP_NAMES = (
    "apples avocados bacon basil beans broccoli butter carrots cereal chicken "
    "chocolate cream cucumber dish soap flour garlic ginger honey ketchup "
    "lemons lettuce mushrooms mustard noodles olive oil onions oranges peanut "
    "butter peppers potatoes rice salmon salt spinach sugar tea toilet paper "
    "tortillas tuna vinegar"
)


def _big_shop_items() -> tuple[Item, ...]:
    """About 40 items with different counts and add times, some checked."""
    words = _BIG_SHOP_NAMES.split()
    # Join the two-word names back together.
    names: list[str] = []
    skip = False
    for index, word in enumerate(words):
        if skip:
            skip = False
            continue
        if word in {"dish", "olive", "peanut", "toilet"}:
            names.append(f"{word} {words[index + 1]}")
            skip = True
        else:
            names.append(word)
    return tuple(
        Item(
            name,
            quantity=(index % 4) + 1 if index % 3 == 0 else None,
            checked=index % 5 == 4,
            add_count=(index * 7) % 11 + 1,
            added_hours_ago=(index * 13) % 200,
            due_in_days=5 if index == 7 else None,
        )
        for index, name in enumerate(names)
    )


# Room name -> list name -> list.
SAMPLE_DATA: dict[str, dict[str, ListSpec]] = {
    "Home": {
        "Groceries": ListSpec(
            ("ICA", "Lidl"),
            (
                Item("milk", 2, tags=("ICA",)),
                Item("bread", description="Rye, sliced"),
                Item("eggs", 12, tags=("Lidl",)),
                Item("cheese", tags=("ICA",)),
                Item("bananas", 6, checked=True),
                Item("coffee", description="Dark roast", tags=("Lidl",), checked=True),
            ),
        ),
        "Hardware store": ListSpec(
            (),
            (
                Item("light bulbs", 3, "E27, warm white"),
                Item("wood screws", description="4x40 mm"),
                Item("paint roller", checked=True),
            ),
        ),
        "Things to fix around the house before the summer holidays start": ListSpec(
            (),
            (
                Item("kitchen tap drips"),
                Item("squeaky bedroom door"),
                Item("replace the broken tile in the hallway"),
            ),
        ),
    },
    SEED_ROOM: {
        # Tags (several per item) with colors, dates, add counts and checked items.
        "Groceries": ListSpec(
            ("ICA", "Lidl", "Coop"),
            (
                Item("milk", 2, tags=("ICA",), due_in_days=0, add_count=9),
                Item("bread", description="Rye, sliced", due_in_days=1, add_count=6),
                Item("eggs", 12, tags=("Lidl",), add_count=4, added_hours_ago=30),
                Item(
                    "cheese", tags=("ICA", "Coop"), due_in_days=-2, added_hours_ago=60
                ),
                Item("tomatoes", 4, tags=("Coop",), added_hours_ago=5),
                Item("yoghurt", tags=("ICA",), due_in_days=4, added_hours_ago=12),
                Item("pasta", 2, added_hours_ago=90),
                Item("butter", tags=("ICA",), checked=True, add_count=7),
                Item(
                    "coffee",
                    description="Dark roast",
                    tags=("Lidl",),
                    checked=True,
                    add_count=5,
                ),
                Item("bananas", 6, checked=True, add_count=3, added_hours_ago=48),
                Item("oat milk", checked=True, add_count=2, added_hours_ago=72),
            ),
            colors=(("ICA", 2), ("Lidl", 0), ("Coop", 1)),
        ),
        # Every kind of due date, for the reminders.
        "Due dates": ListSpec(
            (),
            (
                Item("pay the electricity bill", due_in_days=-5),
                Item("return library books", due_in_days=-1),
                Item("dentist appointment", description="10:30", due_in_days=0),
                Item("buy a birthday gift", due_in_days=1),
                Item("renew passport", due_in_days=3),
                Item("book a car service", due_in_days=10),
                Item("call the plumber"),
                Item("old overdue task (checked)", checked=True, due_in_days=-3),
            ),
        ),
        # One tag per item, with colors.
        "Packing": ListSpec(
            ("Clothes", "Gear", "Food"),
            (
                Item("rain jacket", tags=("Clothes",)),
                Item("wool socks", 4, tags=("Clothes",)),
                Item(
                    "headlamp",
                    description="Check the batteries",
                    tags=("Gear",),
                    due_in_days=1,
                ),
                Item("trail mix", 3, tags=("Food",)),
                Item("map"),
                Item("sleeping bag", 2, tags=("Gear",), checked=True),
            ),
            colors=(("Clothes", 4), ("Gear", 5), ("Food", 3)),
            tag_mode="single",
        ),
        # Hides checked items except the two most recent.
        "Cabin chores": ListSpec(
            (),
            (
                Item("chop firewood", due_in_days=0),
                Item("empty the water tank", description="Before leaving"),
                Item("sweep the porch", checked=True),
                Item("clean the stove", checked=True),
                Item("fix the gate", checked=True),
            ),
            hide_done=("recent", 30, 2),
        ),
        # Long enough to scroll; varied counts and add times for every sort.
        "Big shop": ListSpec((), _big_shop_items()),
        "Empty list": ListSpec((), ()),
    },
}


def _iso_hours_ago(hours: int) -> str:
    stamp = datetime.now(UTC) - timedelta(hours=hours)
    return stamp.strftime("%Y-%m-%dT%H:%M:%S.000Z")


def seed(today: date | None = None) -> bool:
    """Create a disposable database if needed, then load the samples once."""
    today = today or date.today()
    command = ["bun", "--no-env-file", str(DATABASE_TOOL)]
    if not Path(os.environ["DB_PATH"]).exists():
        subprocess.run(command, check=True)
    lists = [
        {
            "room": room,
            "name": name,
            "tags": json.dumps(spec.tags),
            "colors": json.dumps(dict(spec.colors)),
            "mode": spec.tag_mode,
            "visibility": spec.hide_done or ("off", 7, 10),
            "items": [
                [
                    item.name,
                    item.description,
                    item.quantity or 1,
                    int(item.checked),
                    json.dumps(item.tags),
                    None
                    if item.due_in_days is None
                    else (today + timedelta(days=item.due_in_days)).isoformat(),
                    item.add_count,
                    _iso_hours_ago(item.added_hours_ago),
                ]
                for item in spec.items
            ],
        }
        for room, rooms_lists in SAMPLE_DATA.items()
        for name, spec in rooms_lists.items()
    ]
    result = subprocess.run(
        [*command, "--seed"],
        input=json.dumps(lists),
        text=True,
        stdout=subprocess.PIPE,
        check=True,
    )
    return json.loads(result.stdout)


if __name__ == "__main__":
    if seed():
        print(f"Added sample data. {SEED_ROOM} password: {SEED_ROOM_PASSWORD}")
    else:
        print("Sample data is there already; room codes checked.")
