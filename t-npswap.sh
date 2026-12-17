# four numpy programs of about 100 MB in a shared memory that cannot hold them all
for i in 1 2 3 4; do python3 -c "
import numpy as np, time
a = np.full(5000000, $i, dtype=np.float64)
for k in range(6): time.sleep(.3); assert a.sum() == 5000000 * $i; a = a[::-1].copy()
m = np.random.default_rng($i).random((80, 80)); assert np.allclose(np.linalg.inv(m) @ m, np.eye(80)); print('ok   numpy program $i')" & done; wait
