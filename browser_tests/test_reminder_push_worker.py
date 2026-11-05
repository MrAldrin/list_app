"""Exercise the built worker's push listeners with fake event and OS APIs."""

from conftest import ROOT


def test_built_worker_push_and_click_with_fake_events(svelte_build, browser):
    source = (ROOT / "frontend/build/service-worker.js").read_text()
    page = browser.new_page()
    try:
        result = page.evaluate(
            """async source => {
                const handlers = {}, shown = [], opened = [], focused = [];
                const worker = {
                    location: {origin: 'https://list.test'},
                    addEventListener: (name, fn) => handlers[name] = fn,
                    registration: {showNotification: async (title, options) => shown.push({title, options})},
                    clients: {
                        matchAll: async () => [{url: 'https://list.test/room/kitchen-123abc', focus: async () => focused.push(true)}],
                        openWindow: async url => opened.push(url)
                    }
                };
                new Function('globalThis', 'location', source)({self: worker}, {pathname: '/service-worker.js'});
                const run = async (name, event) => {
                    const pending = [];
                    event.waitUntil = promise => pending.push(promise);
                    handlers[name](event);
                    await Promise.all(pending);
                    return pending.length;
                };
                const emptyWaits = await run('push', {data: null});
                const declarativeWaits = await run('push', {data: null, notification: {}});
                const payload = {web_push:8030, notification:{title:'ListR', body:'You have reminders. Open ListR.', navigate:'https://list.test/room/kitchen-123abc', tag:'abcdefghijklmnopqrstuvwx', data:{version:1,id:'abcdefghijklmnopqrstuvwx',privacy:'generic'}}};
                const validWaits = await run('push', {data: {json: () => payload}});
                let closed = 0;
                const clickWaits = await run('notificationclick', {notification:{data:shown[1].options.data, close: () => closed++}});
                await run('notificationclick', {notification:{data:{target:'https://evil.test/'}, close: () => closed++}});
                return {shown, opened, focused, closed, emptyWaits, declarativeWaits, validWaits, clickWaits};
            }""",
            source,
        )
        assert len(result["shown"]) == 2
        assert result["shown"][0]["options"]["data"]["target"] == "https://list.test/"
        assert result["shown"][1]["options"]["tag"] == "abcdefghijklmnopqrstuvwx"
        assert result["opened"] == ["https://list.test/"]
        assert result["focused"] == [True]
        assert result["closed"] == 2
        assert (
            result["emptyWaits"],
            result["declarativeWaits"],
            result["validWaits"],
            result["clickWaits"],
        ) == (1, 0, 1, 1)
    finally:
        page.close()
