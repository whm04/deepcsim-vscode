import numpy as np


def cosine_distance(v1, v2):
    """Distance between vectors."""
    v1 = v1 / np.linalg.norm(v1)
    v2 = v2 / np.linalg.norm(v2)
    score = float(np.dot(v1, v2))
    return 1 - score
