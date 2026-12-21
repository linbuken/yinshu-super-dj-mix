from dataclasses import dataclass, field
from typing import List, Optional, Any


@dataclass
class Segment:
    start: float
    end: float
    label: str


@dataclass
class AllInOneOutput:
    logits_beat: Any = None
    logits_downbeat: Any = None
    logits_section: Any = None
    logits_function: Any = None
    embeddings: Any = None


@dataclass
class DataConfig:
    name: str = 'harmonix'
    demixed: bool = True
    num_instruments: int = 4
    num_labels: int = 10


@dataclass
class Config:
    data: DataConfig = field(default_factory=DataConfig)