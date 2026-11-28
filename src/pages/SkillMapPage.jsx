import { useParams, Link } from 'react-router-dom';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, Circle, CircleDot, Sparkles } from 'lucide-react';
import { api, getApiError } from '../api/client';
import SkillDetailModal from '../components/SkillDetailModal';
import { useAuth } from '../context/useAuth';
import { useSkillStatuses } from '../hooks/useSkillStatuses';

const STATUS_META = {
  not_started: {
    label: 'Не начато',
    icon: Circle,
    className: 'skill-map-node--not-started',
  },
  in_progress: {
    label: 'В процессе',
    icon: CircleDot,
    className: 'skill-map-node--in-progress',
  },
  mastered: {
    label: 'Освоено',
    icon: Check,
    className: 'skill-map-node--mastered',
  },
};

const buildSkillStages = (skills) => {
  const skillsById = new Map(skills.map(skill => [String(skill.id), skill]));
  const stageById = new Map();
  const unresolved = new Set(skillsById.keys());

  while (unresolved.size > 0) {
    const readySkills = skills
      .filter(skill => unresolved.has(String(skill.id)))
      .filter(skill => (skill.prerequisites || []).every(prerequisiteId => {
        const prerequisiteKey = String(prerequisiteId);
        return !skillsById.has(prerequisiteKey) || !unresolved.has(prerequisiteKey);
      }))
      .sort((a, b) => a.order - b.order);

    if (readySkills.length === 0) {
      skills
        .filter(skill => unresolved.has(String(skill.id)))
        .sort((a, b) => a.order - b.order)
        .forEach(skill => {
          const prerequisiteStages = (skill.prerequisites || [])
            .map(String)
            .filter(prerequisiteId => stageById.has(prerequisiteId))
            .map(prerequisiteId => stageById.get(prerequisiteId));
          const stage = prerequisiteStages.length > 0
            ? Math.max(...prerequisiteStages) + 1
            : 0;
          stageById.set(String(skill.id), stage);
          unresolved.delete(String(skill.id));
        });
      continue;
    }

    readySkills.forEach(skill => {
      const prerequisiteStages = (skill.prerequisites || [])
        .map(String)
        .filter(prerequisiteId => stageById.has(prerequisiteId))
        .map(prerequisiteId => stageById.get(prerequisiteId));
      const stage = prerequisiteStages.length > 0
        ? Math.max(...prerequisiteStages) + 1
        : 0;
      stageById.set(String(skill.id), stage);
      unresolved.delete(String(skill.id));
    });
  }

  const lastStage = Math.max(0, ...stageById.values());
  const columns = Array.from({ length: lastStage + 1 }, (_, stage) => (
    skills
      .filter(skill => stageById.get(String(skill.id)) === stage)
      .sort((a, b) => a.order - b.order)
  ));

  const dependentsById = new Map(skills.map(skill => [String(skill.id), []]));
  skills.forEach(skill => {
    (skill.prerequisites || []).forEach(prerequisiteId => {
      dependentsById.get(String(prerequisiteId))?.push(String(skill.id));
    });
  });

  const getPositions = () => {
    const positions = new Map();
    columns.forEach(column => {
      column.forEach((skill, index) => {
        positions.set(
          String(skill.id),
          column.length > 1 ? index / (column.length - 1) : 0.5,
        );
      });
    });
    return positions;
  };

  const reorderStage = (stage, getNeighbors) => {
    const positions = getPositions();
    const currentPositions = new Map(
      columns[stage].map((skill, index) => [String(skill.id), index]),
    );

    columns[stage] = columns[stage]
      .map(skill => {
        const neighbors = getNeighbors(skill)
          .map(neighborId => positions.get(neighborId))
          .filter(position => position !== undefined);
        const currentPosition = currentPositions.get(String(skill.id));
        return {
          skill,
          score: neighbors.length
            ? neighbors.reduce((sum, position) => sum + position, 0) / neighbors.length
            : columns[stage].length > 1
              ? currentPosition / (columns[stage].length - 1)
              : 0.5,
          currentPosition,
        };
      })
      .sort((a, b) => a.score - b.score || a.currentPosition - b.currentPosition)
      .map(({ skill }) => skill);
  };

  for (let pass = 0; pass < 4; pass += 1) {
    for (let stage = 1; stage < columns.length; stage += 1) {
      reorderStage(
        stage,
        skill => (skill.prerequisites || [])
          .map(String)
          .filter(prerequisiteId => stageById.get(prerequisiteId) < stage),
      );
    }

    for (let stage = columns.length - 2; stage >= 0; stage -= 1) {
      reorderStage(
        stage,
        skill => (dependentsById.get(String(skill.id)) || [])
          .filter(dependentId => stageById.get(dependentId) > stage),
      );
    }
  }

  return { columns, stageById };
};

const SkillMapPage = () => {
  const { id } = useParams();

  const [profession, setProfession] = useState(null);
  const [skills, setSkills] = useState([]);
  const [mapData, setMapData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [saveError, setSaveError] = useState('');
  const [selectedSkill, setSelectedSkill] = useState(null);
  const [userSkillStatuses, setUserSkillStatuses] = useState({});
  const [activeSkillId, setActiveSkillId] = useState(null);
  const [mapGeometry, setMapGeometry] = useState({ width: 0, height: 0, connections: [] });
  const mapRef = useRef(null);
  const nodeRefs = useRef(new Map());

  const { currentUser } = useAuth();
  const { getUserMaps, updateSkillStatus } = useSkillStatuses();
  const { columns: skillStages, stageById } = useMemo(() => buildSkillStages(skills), [skills]);
  const skillsById = useMemo(
    () => new Map(skills.map(skill => [String(skill.id), skill])),
    [skills],
  );
  const stageColumnCount = Math.min(4, Math.max(1, skillStages.length));
  const stagePositions = skillStages.map((stageSkills, stageIndex) => {
    const row = Math.floor(stageIndex / stageColumnCount);
    const positionInRow = stageIndex % stageColumnCount;
    return {
      stageSkills,
      stageIndex,
      row,
      column: row % 2 === 0 ? positionInRow : stageColumnCount - 1 - positionInRow,
    };
  });
  const stageRowCount = Math.ceil(skillStages.length / stageColumnCount);

  useEffect(() => {
    const loadData = async () => {
      try {
        const [professionResponse, skillsResponse, userMaps] = await Promise.all([
          api.get(`/professions/${id}`),
          api.get(`/professions/${id}/skills`),
          currentUser ? getUserMaps() : Promise.resolve([]),
        ]);
        const prof = professionResponse.data;
        const professionSkills = skillsResponse.data;

        setProfession(prof);
        setSkills(professionSkills);

        if (currentUser) {
          const userMap = userMaps.find(map => String(map.professionId) === String(id));
          setMapData(userMap || { professionId: id, skills: [] });
          setUserSkillStatuses(Object.fromEntries(
            (userMap?.skills || []).map(skill => [String(skill.skillId), skill.status])
          ));
        } else {
          const saved = localStorage.getItem(`skillmap_profession_${id}`);
          setMapData(saved ? JSON.parse(saved) : null);
          setUserSkillStatuses({});
        }
      } catch (err) {
        console.error('Ошибка загрузки данных карты:', err);
        setError(getApiError(err, 'Не удалось загрузить карту навыков. Попробуйте обновить страницу.'));
      } finally {
        setLoading(false);
      }
    };

    loadData();
  }, [id, currentUser, getUserMaps]);

  useLayoutEffect(() => {
    const mapElement = mapRef.current;
    if (!mapElement || skillStages.length === 0) return undefined;

    let frameId;
    const measureConnections = () => {
      cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(() => {
        const mapBounds = mapElement.getBoundingClientRect();
        const connections = [];

        skills.forEach(skill => {
          const targetId = String(skill.id);
          const targetStage = stageById.get(targetId);
          const targetNode = nodeRefs.current.get(targetId);
          if (!targetNode) return;

          (skill.prerequisites || []).forEach(prerequisiteId => {
            const sourceId = String(prerequisiteId);
            const sourceStage = stageById.get(sourceId);
            const sourceNode = nodeRefs.current.get(sourceId);
            if (
              !sourceNode ||
              sourceStage === undefined ||
              targetStage === undefined ||
              sourceStage >= targetStage
            ) {
              return;
            }

            const sourceBounds = sourceNode.getBoundingClientRect();
            const targetBounds = targetNode.getBoundingClientRect();
            const sourceCenterX = sourceBounds.left + sourceBounds.width / 2 - mapBounds.left;
            const targetCenterX = targetBounds.left + targetBounds.width / 2 - mapBounds.left;
            const sourceCenterY = sourceBounds.top + sourceBounds.height / 2 - mapBounds.top;
            const targetCenterY = targetBounds.top + targetBounds.height / 2 - mapBounds.top;
            const deltaX = targetCenterX - sourceCenterX;
            const deltaY = targetCenterY - sourceCenterY;
            const distance = Math.hypot(deltaX, deltaY);
            if (distance === 0) return;

            const directionX = deltaX / distance;
            const directionY = deltaY / distance;
            const edgeDistance = (bounds) => Math.min(
              Math.abs(directionX) > 0 ? bounds.width / 2 / Math.abs(directionX) : Infinity,
              Math.abs(directionY) > 0 ? bounds.height / 2 / Math.abs(directionY) : Infinity,
            );
            const sourceEdgeDistance = edgeDistance(sourceBounds);
            const targetEdgeDistance = edgeDistance(targetBounds);
            const clearance = Math.max(0, distance - sourceEdgeDistance - targetEdgeDistance);
            const startDistance = sourceEdgeDistance + Math.min(6, clearance * 0.2);
            const endDistance = targetEdgeDistance + Math.min(10, clearance * 0.3);
            const startX = sourceCenterX + directionX * startDistance;
            const startY = sourceCenterY + directionY * startDistance;
            const endX = targetCenterX - directionX * endDistance;
            const endY = targetCenterY - directionY * endDistance;
            const curve = Math.min(64, clearance * 0.4);
            const control1X = startX + directionX * curve;
            const control1Y = startY + directionY * curve;
            const control2X = endX - directionX * curve;
            const control2Y = endY - directionY * curve;
            const path = `M ${startX} ${startY} C ${control1X} ${control1Y}, ${control2X} ${control2Y}, ${endX} ${endY}`;

            connections.push({
              fromId: sourceId,
              toId: targetId,
              path,
            });
          });
        });

        setMapGeometry({
          width: mapElement.clientWidth,
          height: mapElement.clientHeight,
          connections,
        });
      });
    };

    const resizeObserver = new ResizeObserver(measureConnections);
    resizeObserver.observe(mapElement);
    nodeRefs.current.forEach(node => resizeObserver.observe(node));
    window.addEventListener('resize', measureConnections);
    measureConnections();

    return () => {
      cancelAnimationFrame(frameId);
      resizeObserver.disconnect();
      window.removeEventListener('resize', measureConnections);
    };
  }, [skills, skillStages, stageById, stageColumnCount]);

  if (loading) {
    return (
      <div className="max-w-6xl mx-auto px-4 py-8">
        <div className="animate-pulse space-y-6">
          <div className="h-8 bg-gray-200 rounded w-1/3"></div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
            {[1, 2, 3, 4].map(i => (
              <div key={i} className="space-y-3">
                <div className="h-6 bg-gray-200 rounded w-1/2"></div>
                <div className="h-24 bg-gray-200 rounded"></div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (error || !profession) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center">
        <h2 className="text-2xl font-bold text-gray-800 mb-4">{error || 'Профессия не найдена'}</h2>
        <p className="text-gray-600 mb-6">Возможно, она была архивирована или удалена.</p>
        <Link to="/professions" className="inline-block px-4 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 transition-colors">
          Вернуться к списку профессий
        </Link>
      </div>
    );
  }

  const getSkillStatusForSkill = (skillId) => {
    const strSkillId = String(skillId);
    if (currentUser) {
      return userSkillStatuses[strSkillId] || 'not_started';
    }
    return mapData?.selectedSkillIds?.some(sid => String(sid) === strSkillId)
      ? 'mastered'
      : 'not_started';
  };

  const handleUpdateSkillStatus = async (skillId, newStatus) => {
    if (!currentUser) return;
    try {
      await updateSkillStatus(id, skillId, newStatus);
      const strSkillId = String(skillId);
      setUserSkillStatuses(prev => ({ ...prev, [strSkillId]: newStatus }));
      setMapData(prev => ({
        ...prev,
        professionId: id,
        professionName: profession.name,
        skills: [
          ...(prev?.skills || []).filter(skill => String(skill.skillId) !== strSkillId),
          { skillId: strSkillId, status: newStatus },
        ],
        updatedAt: new Date().toISOString(),
      }));
      setSaveError('');
      setSelectedSkill(null);
    } catch (err) {
      setSaveError(getApiError(err, 'Не удалось сохранить статус навыка.'));
    }
  };

  const gaps = skills.filter(skill => {
    const status = currentUser
      ? userSkillStatuses[String(skill.id)] || 'not_started'
      : (mapData?.selectedSkillIds?.some(sid => String(sid) === String(skill.id)) 
          ? 'mastered' 
          : 'not_started');
    return status !== 'mastered';
  });

  const hasGaps = gaps.length > 0;
  const masteredCount = skills.length - gaps.length;
  const inProgressCount = skills.filter(
    skill => getSkillStatusForSkill(skill.id) === 'in_progress',
  ).length;
  const progressPercent = skills.length > 0
    ? Math.round((masteredCount / skills.length) * 100)
    : 0;
  const maxStageSize = Math.max(0, ...skillStages.map(stage => stage.length));
  const stageNodesMinHeight = maxStageSize > 0
    ? maxStageSize * 176 + (maxStageSize - 1) * 26
    : 0;

  return (
    <div className="skill-map-page">
      {saveError && (
        <div role="alert" className="mb-5 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {saveError}
        </div>
      )}

      <div className="skill-map-toolbar">
        <div className="skill-map-breadcrumbs">
          <Link to="/professions">Профессии</Link>
          {currentUser && (
            <Link to="/my-maps">Мои карты</Link>
          )}
        </div>
        {currentUser && hasGaps ? (
          <Link to={`/professions/${id}/plan`} className="skill-map-plan-link">
            План обучения
            <span>{gaps.length}</span>
            <ArrowRight aria-hidden="true" size={16} />
          </Link>
        ) : currentUser ? (
          <span className="skill-map-complete-note">
            <Check aria-hidden="true" size={16} />
            Все навыки освоены
          </span>
        ) : null}
      </div>

      <section className="skill-map-hero">
        <div className="skill-map-hero-copy">
          <span className="skill-map-eyebrow">
            <Sparkles aria-hidden="true" size={15} />
            ТВОЯ КАРТА РАЗВИТИЯ
          </span>
          <h1>{profession.name}</h1>
          {profession.description && <p>{profession.description}</p>}
        </div>

        <div className="skill-map-progress-card" aria-label={`Освоено ${masteredCount} из ${skills.length} навыков`}>
          <div className="skill-map-progress-heading">
            <div>
              <span>Прогресс</span>
              <strong>{masteredCount}<small> / {skills.length}</small></strong>
            </div>
            <span className="skill-map-progress-percent">{progressPercent}%</span>
          </div>
          <div
            className="skill-map-progress-track"
            role="progressbar"
            aria-label="Освоенные навыки"
            aria-valuemin={0}
            aria-valuemax={skills.length}
            aria-valuenow={masteredCount}
          >
            <span style={{ width: `${progressPercent}%` }} />
          </div>
          <div className="skill-map-progress-caption">
            <span>{inProgressCount} в процессе</span>
            <span>{gaps.length} впереди</span>
          </div>
        </div>
      </section>

      <section className="skill-map-route" aria-labelledby="skill-map-route-title">
        <div className="skill-map-route-heading">
          <div>
            <span className="skill-map-section-kicker">ТВОЙ МАРШРУТ</span>
            <h2 id="skill-map-route-title">Карта навыков</h2>
            <p>Стрелки показывают, какие навыки закладывают основу для следующих.</p>
          </div>
          <div className="skill-map-legend" aria-label="Легенда статусов">
            {Object.entries(STATUS_META).map(([status, meta]) => {
              const StatusIcon = meta.icon;
              return (
                <span key={status} className={`skill-map-legend-item ${meta.className}`}>
                  <StatusIcon aria-hidden="true" size={15} />
                  {meta.label}
                </span>
              );
            })}
          </div>
        </div>

        {skillStages.length === 0 ? (
          <div className="skill-map-empty">
            Для этой профессии пока не добавлены навыки.
          </div>
        ) : (
          <div className="skill-map-viewport skill-map-paper">
            <div
              className="skill-map-board"
              ref={mapRef}
              style={{
                minWidth: `max(100%, ${stageColumnCount * 190 + Math.max(0, stageColumnCount - 1) * 20 + 58}px)`,
              }}
            >
              {mapGeometry.width > 0 && (
                <svg
                  className="skill-map-connections"
                  viewBox={`0 0 ${mapGeometry.width} ${mapGeometry.height}`}
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <defs>
                    <marker
                      id="skill-map-arrow"
                      viewBox="0 0 10 10"
                      refX="10"
                      refY="5"
                      markerWidth="10"
                      markerHeight="10"
                      markerUnits="userSpaceOnUse"
                      orient="auto"
                    >
                      <path d="M 0 0 L 10 5 L 0 10 z" />
                    </marker>
                    <marker
                      id="skill-map-arrow-complete"
                      viewBox="0 0 10 10"
                      refX="10"
                      refY="5"
                      markerWidth="10"
                      markerHeight="10"
                      markerUnits="userSpaceOnUse"
                      orient="auto"
                    >
                      <path d="M 0 0 L 10 5 L 0 10 z" />
                    </marker>
                  </defs>
                  {mapGeometry.connections.map(connection => {
                    const isComplete = getSkillStatusForSkill(connection.fromId) === 'mastered';

                    return (
                      <path
                        key={`${connection.fromId}-${connection.toId}`}
                        className={`skill-map-edge${isComplete ? ' is-complete' : ''}`}
                        d={connection.path}
                        markerEnd={`url(#skill-map-arrow${isComplete ? '-complete' : ''})`}
                      />
                    );
                  })}
                </svg>
              )}

              <div
                className="skill-map-stages"
                style={{
                  gridTemplateColumns: `repeat(${stageColumnCount}, minmax(0, 1fr))`,
                  gridTemplateRows: `repeat(${stageRowCount}, max-content)`,
                }}
              >
                {stagePositions.map(({ stageSkills, stageIndex, row, column }) => (
                  <section
                    className="skill-map-stage"
                    key={stageIndex}
                    style={{ gridColumn: column + 1, gridRow: row + 1 }}
                  >
                    <div className="skill-map-stage-heading">
                      <span className="skill-map-stage-number">
                        {String(stageIndex + 1).padStart(2, '0')}
                      </span>
                      <div>
                        <h3>{stageIndex === 0 ? 'Точка старта' : `Этап ${stageIndex + 1}`}</h3>
                        <span>{stageSkills.length} {stageSkills.length === 1 ? 'навык' : 'навыка'}</span>
                      </div>
                    </div>

                    <div
                      className="skill-map-stage-nodes"
                      style={{ minHeight: `${stageNodesMinHeight}px` }}
                    >
                      {stageSkills.map(skill => {
                        const status = getSkillStatusForSkill(skill.id);
                        const meta = STATUS_META[status] || STATUS_META.not_started;
                        const StatusIcon = meta.icon;
                        const prerequisiteNames = (skill.prerequisites || [])
                          .map(prerequisiteId => skillsById.get(String(prerequisiteId))?.name)
                          .filter(Boolean);

                        return (
                          <button
                            key={skill.id}
                            ref={node => {
                              if (node) nodeRefs.current.set(String(skill.id), node);
                              else nodeRefs.current.delete(String(skill.id));
                            }}
                            type="button"
                            className={`skill-map-node ${meta.className}${String(activeSkillId) === String(skill.id) ? ' is-active' : ''}`}
                            aria-label={`${skill.name}. ${meta.label}${prerequisiteNames.length ? `. Требует: ${prerequisiteNames.join(', ')}` : ''}. Открыть подробности.`}
                            onClick={() => setSelectedSkill(skill)}
                            onMouseEnter={() => setActiveSkillId(String(skill.id))}
                            onMouseLeave={() => setActiveSkillId(null)}
                            onFocus={() => setActiveSkillId(String(skill.id))}
                            onBlur={() => setActiveSkillId(null)}
                          >
                            <span className="skill-map-node-topline">
                              <span className="skill-map-node-category">{skill.categoryName || 'Общее'}</span>
                            </span>
                            <span className="skill-map-node-name">{skill.name}</span>
                            {skill.description && (
                              <span className="skill-map-node-description">{skill.description}</span>
                            )}
                            <span className="skill-map-node-status">
                              <StatusIcon aria-hidden="true" size={15} />
                              {meta.label}
                              {(skill.prerequisites || []).some(
                                prerequisiteId => !skillsById.has(String(prerequisiteId)),
                              ) && <span className="skill-map-external-prerequisite">Внешняя основа</span>}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            </div>
          </div>
        )}

        <p className="skill-map-hint">Нажми на узел карты, чтобы открыть описание, материалы и изменить статус.</p>
      </section>

      {selectedSkill && (
        <SkillDetailModal
          skill={selectedSkill}
          allSkills={skills}
          status={getSkillStatusForSkill(selectedSkill.id)}
          userId={currentUser?.id || null}
          onUpdateStatus={handleUpdateSkillStatus}
          onClose={() => setSelectedSkill(null)}
        />
      )}
    </div>
  );
};

export default SkillMapPage;