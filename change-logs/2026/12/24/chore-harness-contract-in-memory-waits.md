The in-memory dev3 Agent contract scenarios spend almost no time waiting: independent chats run side by side, a hung provider times out at once, and no request can leave the test for a real provider.
Another 72 scenarios run inside the test process too, which leaves 24 in processes of their own.
