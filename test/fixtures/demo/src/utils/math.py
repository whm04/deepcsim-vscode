import numpy as np

EPSILON = 1e-9


def similarity_score(x, y):
    """Cosine similarity."""
    x = x / np.linalg.norm(x)
    y = y / np.linalg.norm(y)
    return float(np.dot(x, y))
