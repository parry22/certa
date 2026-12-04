# Window locks, in Python: draw down part of a window lock. The guide shows the region of this
# file; sites/docs/test/samples.test.ts checks that every name it takes from `certa` exists in
# sdks/python, with the arguments it passes.
import os

# #region drawdown
from certa import Certa

certa = Certa(api_key=os.environ["CERTA_API_KEY"], base_url=os.environ["CERTA_API_URL"])
d = certa.locks.drawdown(os.environ["CERTA_LOCK_ID"], "12000000000", execution="managed")
print(d["receiveAmount"], d["depositReleased"], d["remaining"]["usdcNotional"])
# #endregion
