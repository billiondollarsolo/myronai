# myronai (Python SDK)

Agent-native email client for the MyronAI platform.

```python
import asyncio
from myronai import MyronAIClient

async def main():
    client = MyronAIClient()  # reads MYRONAI_API_KEY env
    inbox = await client.inboxes.create({"display_name": "Support agent"})
    print("inbox:", inbox["email_address"])

    # Send (may be held for human approval per org policy)
    res = await client.messages.send(inbox["id"], {
        "to": ["customer@example.com"],
        "subject": "Hello",
        "text": "Hi from your agent",
    })
    print(res)

asyncio.run(main())
```

## Install (dev)

```bash
cd packages/sdk-py
pip install -e .
```
