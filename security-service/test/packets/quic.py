import asyncio, ssl, sys
from aioquic.asyncio import connect
from aioquic.quic.configuration import QuicConfiguration
async def main():
    c = QuicConfiguration(alpn_protocols=["h3"], server_name=sys.argv[1] if sys.argv[1] != '-' else None, verify_mode=ssl.CERT_NONE)
    async with connect("198.51.100.9", 443, configuration=c) as q:
        r, w = await q.create_stream(); w.write_eof(); print(len(await r.read()))
try: asyncio.run(asyncio.wait_for(main(), 3))
except Exception: print(0)
