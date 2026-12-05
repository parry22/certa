# Window locks, in Python: draw down part of a window lock. The guide shows the region of this
# file; sites/docs/test/samples.test.ts checks that every name it takes from `weaveos` exists in
# sdks/python, with the arguments it passes.
import os

# #region drawdown
from weaveos import WeaveOS

weaveos = WeaveOS(api_key=os.environ["WEAVEOS_API_KEY"], base_url=os.environ["WEAVEOS_API_URL"])
d = weaveos.locks.drawdown(os.environ["WEAVEOS_LOCK_ID"], "12000000000", execution="managed")
print(d["receiveAmount"], d["depositReleased"], d["remaining"]["usdcNotional"])
# #endregion
