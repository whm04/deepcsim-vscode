import numpy as np


def cosine_sim(u, v):
    u = u / np.linalg.norm(u)
    v = v / np.linalg.norm(v)
    return np.dot(u, v)
