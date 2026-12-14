import asyncio
import sys

from uvicorn import Config, Server


def main() -> None:
    # 启动本地 Uvicorn 服务，并为 Windows 选择兼容的事件循环。
    config = Config("app.main:create_app", factory=True, host="127.0.0.1", port=8787)
    server = Server(config)
    # psycopg's async connection needs a selector loop on Windows.
    loop_factory = asyncio.SelectorEventLoop if sys.platform == "win32" else None
    asyncio.run(server.serve(), loop_factory=loop_factory)
    if not server.started:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
