# Ersatz für skimage.morphology.disk/opening (nur das, was rembg.post_process_mask nutzt).
import numpy as np
from scipy import ndimage


def disk(radius, dtype=np.uint8):
    r = int(radius)
    y, x = np.ogrid[-r:r + 1, -r:r + 1]
    return (x * x + y * y <= r * r).astype(dtype)


def opening(image, footprint=None, out=None):
    fp = footprint if footprint is not None else disk(1)
    res = ndimage.grey_opening(image, footprint=fp.astype(bool))
    if out is not None:
        out[...] = res
        return out
    return res
